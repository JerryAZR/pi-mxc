import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { getConfigPath } from "../src/config.ts";
import { isSamePath } from "../src/paths.ts";
import {
  buildFilesystemPolicy,
  cleanEnvironment,
  compilePolicy,
} from "../src/policy.ts";
import { createResolvedWorkspace, createWorkspace } from "../src/workspace.ts";
import { withTempDir } from "./helpers.ts";

test("compilePolicy maps workspace, whitelist, network, UI, env, and timeout", async () => {
  await withTempDir(async (base) => {
    const project = path.join(base, "project");
    const temp = path.join(base, "temp");
    const allowedFile = path.join(base, "allowed.txt");
    const allowedDir = path.join(base, "allowed-dir");
    await Promise.all([
      fs.mkdir(project),
      fs.mkdir(temp),
      fs.mkdir(allowedDir),
    ]);

    const workspace = await createResolvedWorkspace({
      projectRoot: project,
      tmpDir: temp,
    });
    const configPath = getConfigPath(workspace);
    const request = compilePolicy({
      workspace,
      whitelist: [allowedFile, allowedDir, configPath],
      command: "Write-Output hi",
      environment: { KEEP: "value", DROP: undefined },
      timeoutMs: 1500,
    });

    assert.equal(request.command, "Write-Output hi");
    assert.equal(request.workingDirectory, workspace.cwd);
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

    const readwrite = request.filesystem?.readwritePaths ?? [];
    assert.ok(
      readwrite.some((entry) => isSamePath(entry, workspace.projectRoot, workspace.flavor)),
    );
    assert.ok(
      readwrite.some((entry) => isSamePath(entry, workspace.tmpDir, workspace.flavor)),
    );
    assert.ok(readwrite.some((entry) => isSamePath(entry, allowedFile, workspace.flavor)));
    assert.ok(readwrite.some((entry) => isSamePath(entry, allowedDir, workspace.flavor)));
    assert.ok(!readwrite.some((entry) => isSamePath(entry, configPath, workspace.flavor)));

    const readonly = request.filesystem?.readonlyPaths ?? [];
    for (let code = "A".charCodeAt(0); code <= "Z".charCodeAt(0); code += 1) {
      assert.ok(readonly.includes(`${String.fromCharCode(code)}:\\`));
    }
    assert.ok(readonly.some((entry) => isSamePath(entry, configPath, workspace.flavor)));
  });
});

test("compilePolicy omits environment and timeout when not provided", () => {
  const workspace = createWorkspace({
    projectRoot: "/project",
    tmpDir: "/tmp",
    flavor: "posix",
  });
  const request = compilePolicy({
    workspace,
    whitelist: ["/allowed"],
    command: "ls",
  });

  assert.equal("environment" in request, false);
  assert.equal("timeoutMs" in request, false);
  assert.equal(request.workingDirectory, "/project");
  assert.deepEqual(request.filesystem, {
    readwritePaths: ["/project", "/tmp", "/allowed"],
    readonlyPaths: ["/", "/project/.pi/mxc-config.toml"],
  });
});

test("buildFilesystemPolicy uses custom cwd-independent writable roots", () => {
  const workspace = createWorkspace({
    projectRoot: "/project",
    cwd: "/project/sub",
    tmpDir: "/tmp",
    flavor: "posix",
  });
  const policy = buildFilesystemPolicy(workspace, ["/project/.pi/mxc-config.toml"]);

  assert.deepEqual(policy.readwritePaths, ["/project", "/tmp"]);
  assert.ok(policy.readonlyPaths?.includes("/project/.pi/mxc-config.toml"));
});

test("cleanEnvironment filters non-string values", () => {
  const env: NodeJS.ProcessEnv = {
    GOOD: "yes",
    EMPTY: "",
    MISSING: undefined,
  };
  assert.deepEqual(cleanEnvironment(env), { GOOD: "yes", EMPTY: "" });
});
