import assert from "node:assert/strict";
import test from "node:test";
import { createAccessPolicy } from "../src/access-policy.ts";
import { getConfigPath } from "../src/config.ts";
import { isPathWithin, isSamePath } from "../src/paths.ts";
import { createWorkspace } from "../src/workspace.ts";

test("createAccessPolicy dedupes defaults and whitelist in its export", () => {
  const workspace = createWorkspace({
    projectRoot: "C:\\Temp\\proj",
    tmpDir: "C:\\Temp",
    flavor: "windows",
  });
  const policy = createAccessPolicy(workspace, ["c:\\temp\\proj", "D:\\Work"]);
  assert.deepEqual(policy.toMxcFilesystemPolicy().readwritePaths, [
    "C:\\Temp\\proj",
    "C:\\Temp",
    "D:\\Work",
  ]);
});

test("checkWritable returns the first covering root", () => {
  const workspace = createWorkspace({
    projectRoot: "C:\\Work\\proj",
    tmpDir: "C:\\Temp",
    flavor: "windows",
  });
  const policy = createAccessPolicy(workspace, ["D:\\Shared"]);
  assert.deepEqual(policy.checkWritable("C:\\Work\\proj\\src"), {
    allowed: true,
    coveredBy: "C:\\Work\\proj",
  });
  assert.deepEqual(policy.checkWritable("c:\\temp\\scratch"), {
    allowed: true,
    coveredBy: "C:\\Temp",
  });
  assert.deepEqual(policy.checkWritable("D:\\Shared\\lib"), {
    allowed: true,
    coveredBy: "D:\\Shared",
  });
  assert.deepEqual(policy.checkWritable("E:\\Other"), {
    allowed: false,
    reason: "outside_writable_roots",
  });
});

test("checkWritable protects the pi-mxc config file", () => {
  const workspace = createWorkspace({
    projectRoot: "C:\\Work\\proj",
    tmpDir: "C:\\Temp",
    flavor: "windows",
  });
  const configPath = getConfigPath(workspace);
  const policy = createAccessPolicy(workspace, []);
  assert.deepEqual(policy.checkWritable(configPath), {
    allowed: false,
    reason: "protected_config",
  });
  assert.deepEqual(policy.checkWritable(configPath.toUpperCase()), {
    allowed: false,
    reason: "protected_config",
  });
  const withConfigInWhitelist = createAccessPolicy(workspace, [configPath]);
  assert.deepEqual(withConfigInWhitelist.checkWritable(configPath), {
    allowed: false,
    reason: "protected_config",
  });
  assert.deepEqual(withConfigInWhitelist.checkWritable("C:\\Work\\proj\\other.toml"), {
    allowed: true,
    coveredBy: "C:\\Work\\proj",
  });
  const exported = withConfigInWhitelist.toMxcFilesystemPolicy();
  assert.ok(!exported.readwritePaths?.includes(configPath));
  assert.ok(exported.readonlyPaths?.includes(configPath));
});

test("query and export agree on writable, protected, and denied paths", () => {
  const workspace = createWorkspace({
    projectRoot: "C:\\Work\\proj",
    tmpDir: "C:\\Temp",
    flavor: "windows",
  });
  const whitelistedFile = "D:\\Shared\\config.toml";
  const whitelistedDir = "E:\\SharedDir";
  const configPath = getConfigPath(workspace);
  const policy = createAccessPolicy(workspace, [whitelistedFile, whitelistedDir, configPath]);
  const exported = policy.toMxcFilesystemPolicy();
  const writableRoots = exported.readwritePaths ?? [];
  const readonlyRoots = exported.readonlyPaths ?? [];

  for (const target of [
    "C:\\Work\\proj\\src\\file.ts",
    "c:\\temp\\scratch.txt",
    whitelistedFile,
    "E:\\SharedDir\\child.txt",
  ]) {
    const access = policy.checkWritable(target);
    assert.equal(access.allowed, true, target);
    if (!access.allowed) continue;
    assert.ok(
      writableRoots.some(
        (root) =>
          isSamePath(root, access.coveredBy, workspace.flavor) &&
          isPathWithin(root, target, workspace.flavor),
      ),
      target,
    );
  }

  const denied = "F:\\Outside\\file.txt";
  assert.equal(policy.checkWritable(denied).allowed, false);
  assert.ok(!writableRoots.some((root) => isPathWithin(root, denied, workspace.flavor)));

  assert.deepEqual(policy.checkWritable(configPath), {
    allowed: false,
    reason: "protected_config",
  });
  assert.ok(readonlyRoots.some((root) => isSamePath(root, configPath, workspace.flavor)));
  assert.ok(!writableRoots.some((root) => isSamePath(root, configPath, workspace.flavor)));
});

test("nested whitelist entries canonicalize and parent grants keep config protected", () => {
  const workspace = createWorkspace({
    projectRoot: "C:\\Work\\proj",
    tmpDir: "C:\\Temp",
    flavor: "windows",
  });
  const child = "D:\\Shared\\child";
  const policy = createAccessPolicy(workspace, [child, "D:\\Shared"]);

  assert.deepEqual(policy.whitelist, ["D:\\Shared"]);
  assert.deepEqual(policy.findCoverage(child), {
    scope: "D:\\Shared",
    kind: "grant",
    relation: "ancestor",
  });
  assert.deepEqual(policy.checkWritable(child), {
    allowed: true,
    coveredBy: "D:\\Shared",
  });

  const parentGrant = createAccessPolicy(workspace, ["C:\\Work"]);
  assert.deepEqual(parentGrant.checkWritable("C:\\Work\\other\\file"), {
    allowed: true,
    coveredBy: "C:\\Work",
  });
  assert.deepEqual(parentGrant.checkWritable(getConfigPath(workspace)), {
    allowed: false,
    reason: "protected_config",
  });

  const clone = parentGrant.cloneScopeSet();
  clone.addScope("D:\\CloneOnly");
  assert.deepEqual(parentGrant.whitelist, ["C:\\Work"]);
  assert.deepEqual(clone.scopes, ["C:\\Work", "D:\\CloneOnly"]);
});

test("path grants cover the exact path and reject siblings", () => {
  const workspace = createWorkspace({
    projectRoot: "C:\\Work\\proj",
    tmpDir: "C:\\Temp",
    flavor: "windows",
  });
  const file = "D:\\Shared\\config.toml";
  const policy = createAccessPolicy(workspace, [file]);
  assert.deepEqual(policy.checkWritable(file), {
    allowed: true,
    coveredBy: file,
  });
  assert.deepEqual(policy.checkWritable("d:\\shared\\CONFIG.TOML"), {
    allowed: true,
    coveredBy: file,
  });
  assert.deepEqual(policy.checkWritable("D:\\Shared\\sibling.txt"), {
    allowed: false,
    reason: "outside_writable_roots",
  });
});
