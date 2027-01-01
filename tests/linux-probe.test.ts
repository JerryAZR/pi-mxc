import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { probeLinuxShell } from "../src/linux-probe.ts";
import type { MxcSpawnFunction } from "../src/mxc-exec.ts";
import { withTempDir } from "./helpers.ts";

const linuxOnly = { skip: process.platform !== "linux" };

function fakeProcess(stdout = "pi-mxc-probe-ok\n", exitCode = 0, timedOut = false) {
  return {
    standardOutput: Readable.from([Buffer.from(stdout)]),
    standardError: null,
    wait: async () => ({ exitCode, timedOut }),
    kill() {},
    dispose() {},
  };
}

test(
  "probeLinuxShell with slirp probes both network modes and caches network failure",
  linuxOnly,
  async () => {
    await withTempDir(async (project) => {
      const modes: string[] = [];
      let modesAtSlirpCheck: string[] | undefined;
      const spawn: MxcSpawnFunction = async (request) => {
        const egress = request.network?.egress?.default ?? "unknown";
        modes.push(egress);
        if (egress === "allow") throw new Error("network namespace unavailable");
        return fakeProcess();
      };

      const result = await probeLinuxShell({
        cwd: project,
        hasLinuxNetwork: () => {
          modesAtSlirpCheck = [...modes];
          return true;
        },
        spawn,
      });
      assert.deepEqual(result, { supported: true, networkSupport: "unsupported" });
      assert.deepEqual(modesAtSlirpCheck, ["deny"]);
      assert.ok(modes.includes("allow"));
      assert.ok(modes.includes("deny"));
    });
  },
);

test(
  "probeLinuxShell with slirp reports unsupported when both probes fail",
  linuxOnly,
  async () => {
    await withTempDir(async (project) => {
      const modes: string[] = [];
      const spawn: MxcSpawnFunction = async (request) => {
        modes.push(request.network?.egress?.default ?? "unknown");
        throw new Error("sandbox unavailable");
      };
      const result = await probeLinuxShell({
        cwd: project,
        hasLinuxNetwork: () => true,
        spawn,
      });
      assert.equal(result.supported, false);
      assert.equal(result.networkSupport, "unsupported");
      assert.match(result.reason ?? "", /sandbox unavailable/);
      assert.ok(modes.includes("allow"));
      assert.ok(modes.includes("deny"));
    });
  },
);

test(
  "probeLinuxShell without slirp probes only network-off",
  linuxOnly,
  async () => {
    await withTempDir(async (project) => {
      const modes: string[] = [];
      const spawn: MxcSpawnFunction = async (request) => {
        modes.push(request.network?.egress?.default ?? "unknown");
        return fakeProcess();
      };
      const result = await probeLinuxShell({
        cwd: project,
        hasLinuxNetwork: () => false,
        spawn,
      });
      assert.deepEqual(result, { supported: true, networkSupport: "unknown" });
      assert.deepEqual(modes, ["deny"]);
    });
  },
);

test(
  "probeLinuxShell without slirp reports unsupported when network-off launch fails",
  linuxOnly,
  async () => {
    await withTempDir(async (project) => {
      const spawn: MxcSpawnFunction = async () => {
        throw new Error("userns denied");
      };
      const result = await probeLinuxShell({
        cwd: project,
        hasLinuxNetwork: () => false,
        spawn,
      });
      assert.equal(result.supported, false);
      assert.equal(result.networkSupport, "unknown");
      assert.match(result.reason ?? "", /userns denied/);
    });
  },
);

test(
  "probeLinuxShell reports unsupported when network-off fails even if network-on succeeds",
  linuxOnly,
  async () => {
    await withTempDir(async (project) => {
      const spawn: MxcSpawnFunction = async (request) => {
        const egress = request.network?.egress?.default;
        if (egress === "deny") throw new Error("network-off launch failed");
        return fakeProcess();
      };
      const result = await probeLinuxShell({
        cwd: project,
        hasLinuxNetwork: () => true,
        spawn,
      });
      assert.equal(result.supported, false);
      assert.equal(result.networkSupport, "supported");
      assert.match(result.reason ?? "", /network-off launch failed/);
    });
  },
);

test(
  "probeLinuxShell times out a hanging launch",
  linuxOnly,
  async () => {
    await withTempDir(async (project) => {
      const result = await probeLinuxShell({
        cwd: project,
        hasLinuxNetwork: () => false,
        timeoutMs: 20,
        spawn: () => new Promise<never>(() => {}),
      });
      assert.equal(result.supported, false);
      assert.equal(result.networkSupport, "unknown");
      assert.match(result.reason ?? "", /timed out/);
    });
  },
);
