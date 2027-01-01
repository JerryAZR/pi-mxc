import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import test from "node:test";
import {
  createMxcBashOperations,
  createMxcPowerShellOperations,
} from "../src/shell-operations.ts";
import {
  createStatusController,
  PI_MXC_STATUS_KEY,
  setNetworkDegraded,
} from "../src/status.ts";
import {
  configPathFor,
  recordingStatus,
  withTempDir,
} from "./helpers.ts";

test(
  "shell orchestration clears config and sandbox issues as they resolve",
  { skip: process.platform !== "win32" },
  async () => {
    await withTempDir(async (project) => {
      const configPath = configPathFor(project);
      await fs.writeFile(configPath, "version = 1\nwhitelist = [", "utf8");
      const statuses: Array<[string, string | undefined]> = [];
      const status = createStatusController();
      status.bind({
        setStatus(key: string, text: string | undefined) {
          statuses.push([key, text]);
        },
      });
      let failSpawn = true;
      const fakeProcess = {
        standardOutput: null,
        standardError: null,
        wait: async () => ({ exitCode: 0, timedOut: false }),
        kill() {},
        dispose() {},
      };
      const operations = createMxcPowerShellOperations({
        status,
        spawn: async () => {
          if (failSpawn) throw new Error("mxc down");
          return fakeProcess;
        },
        localOperations: {
          exec: async () => ({ exitCode: 0 }),
        },
      });

      await operations.exec("cmd", project, { onData() {}, env: process.env });
      assert.match(statuses.at(-1)?.[1] ?? "", /PowerShell is unsandboxed/);

      await fs.writeFile(configPath, "version = 1\nwhitelist = []\n", "utf8");
      failSpawn = false;
      await operations.exec("cmd", project, { onData() {}, env: process.env });
      assert.deepEqual(statuses.at(-1), [PI_MXC_STATUS_KEY, undefined]);
    });
  },
);

test(
  "PowerShell operations fall back to local PowerShell when MXC cannot launch and report status",
  { skip: process.platform !== "win32" },
  async () => {
    await withTempDir(async (project) => {
      const status = recordingStatus();
      let localCalls = 0;
      const output: Buffer[] = [];
      const operations = createMxcPowerShellOperations({
        status: status.writer,
        spawn: async () => {
          throw new Error("mxc boom");
        },
        localOperations: {
          exec: async (command, _cwd, options) => {
            localCalls += 1;
            options.onData(Buffer.from(`local:${command}`));
            return { exitCode: 7 };
          },
        },
      });
      const result = await operations.exec("Get-ChildItem", project, {
        onData: (data) => output.push(data),
        env: process.env,
      });
      assert.equal(localCalls, 1);
      assert.equal(result.exitCode, 7);
      assert.equal(Buffer.concat(output).toString("utf8"), "local:Get-ChildItem");
      assert.ok(
        status
          .messages()
          .some(
            (message) =>
              message.includes("PowerShell is unsandboxed") && message.includes("mxc boom"),
          ),
      );
    });
  },
);

test(
  "bash operations fall back to local bash when MXC cannot launch and report status",
  { skip: process.platform !== "linux" },
  async () => {
    await withTempDir(async (project) => {
      const status = recordingStatus();
      let localCalls = 0;
      const output: Buffer[] = [];
      const operations = createMxcBashOperations({
        status: status.writer,
        spawn: async () => {
          throw new Error("mxc boom");
        },
        localOperations: {
          exec: async (command, _cwd, options) => {
            localCalls += 1;
            options.onData(Buffer.from(`local:${command}`));
            return { exitCode: 7 };
          },
        },
      });
      const result = await operations.exec("echo hi", project, {
        onData: (data) => output.push(data),
        env: process.env,
      });
      assert.equal(localCalls, 1);
      assert.equal(result.exitCode, 7);
      assert.equal(Buffer.concat(output).toString("utf8"), "local:echo hi");
      assert.ok(
        status
          .messages()
          .some(
            (message) =>
              message.includes("bash is unsandboxed") && message.includes("mxc boom"),
          ),
      );
    });
  },
);

test(
  "bash operations clear a stale network warning after a successful spawn",
  { skip: process.platform !== "linux" },
  async () => {
    await withTempDir(async (project) => {
      const statuses: Array<[string, string | undefined]> = [];
      const status = createStatusController();
      status.bind({
        setStatus(key: string, value: string | undefined) {
          statuses.push([key, value]);
        },
      });
      setNetworkDegraded(status, true);
      const operations = createMxcBashOperations({
        status,
        hasLinuxNetwork: () => true,
        spawn: async () => ({
          standardOutput: null,
          standardError: null,
          wait: async () => ({ exitCode: 0, timedOut: false }),
          kill() {},
          dispose() {},
        }),
      });

      await operations.exec("echo hi", project, {
        onData() {},
        env: process.env,
      });
      assert.deepEqual(statuses.at(-1), [PI_MXC_STATUS_KEY, undefined]);
    });
  },
);

test(
  "bash operations retry with network denied when network-enabled launch fails",
  { skip: process.platform !== "linux" },
  async () => {
    await withTempDir(async (project) => {
      const requests: Array<{ network?: unknown }> = [];
      const statuses: Array<[string, string | undefined]> = [];
      const status = createStatusController();
      status.bind({
        setStatus(key: string, value: string | undefined) {
          statuses.push([key, value]);
        },
      });
      let localCalls = 0;
      const operations = createMxcBashOperations({
        status,
        hasLinuxNetwork: () => true,
        spawn: async (request) => {
          requests.push(request);
          if (requests.length === 1) throw new Error("network namespace unavailable");
          return {
            standardOutput: null,
            standardError: null,
            wait: async () => ({ exitCode: 0, timedOut: false }),
            kill() {},
            dispose() {},
          };
        },
        localOperations: {
          exec: async () => {
            localCalls += 1;
            return { exitCode: 0 };
          },
        },
      });

      const result = await operations.exec("echo hi", project, {
        onData() {},
        env: process.env,
      });
      assert.equal(result.exitCode, 0);
      assert.equal(localCalls, 0);
      assert.equal(requests.length, 2);
      assert.deepEqual(
        requests.map((request) => (request as any).network.egress.default),
        ["allow", "deny"],
      );
      assert.match(statuses.at(-1)?.[1] ?? "", /slirp4netns/);

      await operations.exec("echo again", project, {
        onData() {},
        env: process.env,
      });
      assert.equal(requests.length, 3);
      assert.equal((requests[2] as any).network.egress.default, "deny");
    });
  },
);

test(
  "bash operations use the configured shellPath",
  { skip: process.platform !== "linux" },
  async () => {
    await withTempDir(async (project) => {
      const requests: Array<{ command: string }> = [];
      const operations = createMxcBashOperations({
        shellPath: "/bin/sh",
        hasLinuxNetwork: () => true,
        spawn: async (request) => {
          requests.push(request);
          return {
            standardOutput: null,
            standardError: null,
            wait: async () => ({ exitCode: 0, timedOut: false }),
            kill() {},
            dispose() {},
          };
        },
      });

      await operations.exec("echo hi", project, {
        onData() {},
        env: process.env,
      });
      assert.equal(requests.length, 1);
      assert.ok(requests[0]!.command.startsWith("'/bin/sh' '-c' "));
    });
  },
);

test(
  "bash operations cache a failed launch before throwing on abort",
  { skip: process.platform !== "linux" },
  async () => {
    await withTempDir(async (project) => {
      const controller = new AbortController();
      const requests: Array<{ network?: any }> = [];
      const operations = createMxcBashOperations({
        hasLinuxNetwork: () => true,
        spawn: async (request) => {
          requests.push(request);
          if (requests.length === 1) {
            controller.abort();
            throw new Error("launch failed");
          }
          return {
            standardOutput: null,
            standardError: null,
            wait: async () => ({ exitCode: 0, timedOut: false }),
            kill() {},
            dispose() {},
          };
        },
      });

      await assert.rejects(
        operations.exec("echo hi", project, {
          onData() {},
          env: process.env,
          signal: controller.signal,
        }),
        /aborted/,
      );
      assert.equal(requests.length, 1);

      await operations.exec("echo after", project, {
        onData() {},
        env: process.env,
      });
      assert.equal(requests.length, 2);
      assert.equal(requests[1]!.network.egress.default, "deny");
    });
  },
);

test(
  "bash operations use cached network launch failure without retrying network-on",
  { skip: process.platform !== "linux" },
  async () => {
    await withTempDir(async (project) => {
      const requests: Array<{ network?: unknown }> = [];
      const operations = createMxcBashOperations({
        hasLinuxNetwork: () => true,
        networkCache: { support: "unsupported" },
        spawn: async (request) => {
          requests.push(request);
          return {
            standardOutput: null,
            standardError: null,
            wait: async () => ({ exitCode: 0, timedOut: false }),
            kill() {},
            dispose() {},
          };
        },
      });

      await operations.exec("echo hi", project, {
        onData() {},
        env: process.env,
      });
      assert.equal(requests.length, 1);
      assert.equal((requests[0] as any).network.egress.default, "deny");
    });
  },
);
