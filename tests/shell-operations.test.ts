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
