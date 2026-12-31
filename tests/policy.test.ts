import assert from "node:assert/strict";
import test from "node:test";
import { createAccessPolicy } from "../src/access-policy.ts";
import { getConfigPath } from "../src/config.ts";
import { isSamePath } from "../src/paths.ts";
import {
  allowAllNetwork,
  compilePolicy,
  networkPolicyFor,
} from "../src/policy.ts";
import { cleanEnvironment } from "../src/util.ts";
import { createWorkspace } from "../src/workspace.ts";

test("compilePolicy maps filesystem, network, UI, env, and timeout", () => {
  const filesystem = {
    readwritePaths: ["/project", "/tmp"],
    readonlyPaths: ["/", "/project/.pi-mxc.toml"],
  };
  const request = compilePolicy({
    command: "Write-Output hi",
    filesystem,
    network: allowAllNetwork(),
    workingDirectory: "/project",
    environment: { KEEP: "value", DROP: undefined },
    timeoutMs: 1500,
  });

  assert.equal(request.command, "Write-Output hi");
  assert.equal(request.workingDirectory, "/project");
  assert.equal(request.timeoutMs, 1500);
  assert.deepEqual(request.environment, { KEEP: "value" });
  assert.deepEqual(request.network, {
    egress: { default: "allow" },
    ingress: { default: "allow", hostLoopback: "allow" },
  });
  assert.deepEqual(request.ui, {
    disable: false,
    clipboard: "none",
    allowInputInjection: false,
  });
  assert.deepEqual(request.filesystem, filesystem);
});

test("compilePolicy omits environment and timeout when not provided", () => {
  const filesystem = {
    readwritePaths: ["/project", "/tmp", "/allowed"],
    readonlyPaths: ["/", "/project/.pi-mxc.toml"],
  };
  const request = compilePolicy({
    command: "ls",
    filesystem,
    network: allowAllNetwork(),
    workingDirectory: "/project",
  });

  assert.equal("environment" in request, false);
  assert.equal("timeoutMs" in request, false);
  assert.equal(request.workingDirectory, "/project");
  assert.deepEqual(request.filesystem, filesystem);
});

test("networkPolicyFor selects backend-compatible network policy", () => {
  assert.deepEqual(networkPolicyFor("win32", true), allowAllNetwork());
  assert.deepEqual(networkPolicyFor("win32", false), {
    egress: { default: "deny" },
    ingress: { default: "deny", hostLoopback: "deny" },
  });
  assert.deepEqual(networkPolicyFor("linux", true), {
    egress: { default: "allow" },
    ingress: { default: "deny", hostLoopback: "deny" },
  });
  assert.deepEqual(networkPolicyFor("linux", false), {
    egress: { default: "deny" },
    ingress: { default: "deny", hostLoopback: "deny" },
  });
});

test("access policy export uses workspace roots independent of cwd", () => {
  const workspace = createWorkspace({
    projectRoot: "/project",
    cwd: "/project/sub",
    tmpDir: "/tmp",
    flavor: "posix",
  });
  const configPath = getConfigPath(workspace);
  const policy = createAccessPolicy(workspace, [configPath]);
  const exported = policy.toMxcFilesystemPolicy();

  assert.deepEqual(exported.readwritePaths, ["/project", "/tmp"]);
  assert.ok(exported.readonlyPaths?.includes(configPath));
  assert.ok(
    (exported.readwritePaths ?? []).some((entry) =>
      isSamePath(entry, "/project", "posix"),
    ),
  );
});

test("cleanEnvironment filters non-string values", () => {
  const env: NodeJS.ProcessEnv = {
    GOOD: "yes",
    EMPTY: "",
    MISSING: undefined,
  };
  assert.deepEqual(cleanEnvironment(env), { GOOD: "yes", EMPTY: "" });
});
