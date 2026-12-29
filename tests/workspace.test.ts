import assert from "node:assert/strict";
import test from "node:test";
import {
  checkWritablePath,
  createWorkspace,
  defaultWritableRoots,
  effectiveWritableRoots,
  findCoveringWritableRoot,
  resolveWorkspacePath,
} from "../src/workspace.ts";

test("createWorkspace normalizes paths and defaults cwd to projectRoot", () => {
  const workspace = createWorkspace({
    projectRoot: "D:\\Work\\proj\\",
    tmpDir: "C:\\Temp\\",
    flavor: "windows",
  });
  assert.deepEqual(workspace, {
    projectRoot: "D:\\Work\\proj",
    cwd: "D:\\Work\\proj",
    tmpDir: "C:\\Temp",
    flavor: "windows",
  });
});

test("createWorkspace can use a distinct cwd", () => {
  const workspace = createWorkspace({
    projectRoot: "D:\\Work\\proj",
    cwd: "D:\\Work\\proj\\sub",
    tmpDir: "C:\\Temp",
    flavor: "windows",
  });
  assert.equal(workspace.cwd, "D:\\Work\\proj\\sub");
  assert.equal(resolveWorkspacePath(workspace, "..\\shared"), "D:\\Work\\proj\\shared");
  assert.equal(resolveWorkspacePath(workspace, "D:/Other/"), "D:\\Other");
});

test("default and effective writable roots dedupe by workspace flavor", () => {
  const workspace = createWorkspace({
    projectRoot: "C:\\Temp\\proj",
    tmpDir: "C:\\Temp",
    flavor: "windows",
  });
  assert.deepEqual(defaultWritableRoots(workspace), ["C:\\Temp\\proj", "C:\\Temp"]);
  assert.deepEqual(
    effectiveWritableRoots(workspace, ["c:\\temp\\proj", "D:\\Work"]),
    ["C:\\Temp\\proj", "C:\\Temp", "D:\\Work"],
  );
});

test("findCoveringWritableRoot returns the first covering root", () => {
  const workspace = createWorkspace({
    projectRoot: "C:\\Work\\proj",
    tmpDir: "C:\\Temp",
    flavor: "windows",
  });
  const roots = effectiveWritableRoots(workspace, ["D:\\Shared"]);
  assert.equal(
    findCoveringWritableRoot(workspace, roots, "C:\\Work\\proj\\src"),
    "C:\\Work\\proj",
  );
  assert.equal(
    findCoveringWritableRoot(workspace, roots, "D:\\Shared\\lib"),
    "D:\\Shared",
  );
  assert.equal(findCoveringWritableRoot(workspace, roots, "E:\\Other"), undefined);
});

test("checkWritablePath is the shared allowed/covering-root decision", () => {
  const workspace = createWorkspace({
    projectRoot: "C:\\Work\\proj",
    tmpDir: "C:\\Temp",
    flavor: "windows",
  });
  const whitelist = ["D:\\Shared"];
  assert.deepEqual(checkWritablePath(workspace, whitelist, "C:\\Work\\proj\\src"), {
    allowed: true,
    coveredBy: "C:\\Work\\proj",
  });
  assert.deepEqual(checkWritablePath(workspace, whitelist, "c:\\temp\\scratch"), {
    allowed: true,
    coveredBy: "C:\\Temp",
  });
  assert.deepEqual(checkWritablePath(workspace, whitelist, "D:\\Shared\\lib"), {
    allowed: true,
    coveredBy: "D:\\Shared",
  });
  assert.deepEqual(checkWritablePath(workspace, whitelist, "E:\\Other"), {
    allowed: false,
  });
});

test("checkWritablePath protects the pi-mxc config file", () => {
  const workspace = createWorkspace({
    projectRoot: "C:\\Work\\proj",
    tmpDir: "C:\\Temp",
    flavor: "windows",
  });
  const configPath = "C:\\Work\\proj\\.pi\\mxc-config.toml";
  assert.deepEqual(checkWritablePath(workspace, [], configPath), { allowed: false });
  assert.deepEqual(
    checkWritablePath(workspace, [], "c:\\work\\proj\\.PI\\MXC-CONFIG.TOML"),
    { allowed: false },
  );
  assert.deepEqual(checkWritablePath(workspace, [configPath], configPath), { allowed: false });
  assert.deepEqual(checkWritablePath(workspace, [], "C:\\Work\\proj\\.pi\\other.toml"), {
    allowed: true,
    coveredBy: "C:\\Work\\proj",
  });
});

test("file whitelist entries cover only that exact path", () => {
  const workspace = createWorkspace({
    projectRoot: "C:\\Work\\proj",
    tmpDir: "C:\\Temp",
    flavor: "windows",
  });
  const file = "D:\\Shared\\config.toml";
  const whitelist = [file];
  assert.deepEqual(checkWritablePath(workspace, whitelist, file), {
    allowed: true,
    coveredBy: file,
  });
  assert.deepEqual(checkWritablePath(workspace, whitelist, "d:\\shared\\CONFIG.TOML"), {
    allowed: true,
    coveredBy: file,
  });
  assert.deepEqual(checkWritablePath(workspace, whitelist, "D:\\Shared\\sibling.txt"), {
    allowed: false,
  });
});
