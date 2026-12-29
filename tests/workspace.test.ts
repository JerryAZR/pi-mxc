import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspace } from "../src/workspace.ts";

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
});
