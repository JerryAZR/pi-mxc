import assert from "node:assert/strict";
import test from "node:test";
import { createAccessPolicy } from "../src/access-policy.ts";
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
  const configPath = "C:\\Work\\proj\\.pi\\mxc-config.toml";
  const policy = createAccessPolicy(workspace, []);
  assert.deepEqual(policy.checkWritable(configPath), {
    allowed: false,
    reason: "protected_config",
  });
  assert.deepEqual(policy.checkWritable("c:\\work\\proj\\.PI\\MXC-CONFIG.TOML"), {
    allowed: false,
    reason: "protected_config",
  });
  const withConfigInWhitelist = createAccessPolicy(workspace, [configPath]);
  assert.deepEqual(withConfigInWhitelist.checkWritable(configPath), {
    allowed: false,
    reason: "protected_config",
  });
  assert.deepEqual(withConfigInWhitelist.checkWritable("C:\\Work\\proj\\.pi\\other.toml"), {
    allowed: true,
    coveredBy: "C:\\Work\\proj",
  });
  const exported = withConfigInWhitelist.toMxcFilesystemPolicy();
  assert.ok(!exported.readwritePaths?.includes(configPath));
  assert.ok(exported.readonlyPaths?.includes(configPath));
});

test("file whitelist entries cover only that exact path", () => {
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
