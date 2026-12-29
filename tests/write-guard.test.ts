import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { getConfigPath, saveConfig } from "../src/config.ts";
import { currentPathFlavor } from "../src/paths.ts";
import { createStatusController } from "../src/status.ts";
import { guardWriteOrEditToolCall } from "../src/write-guard.ts";
import { createWorkspace } from "../src/workspace.ts";
import { makeTempDir } from "./helpers.ts";

function createEnv() {
  const base = fs.realpathSync(makeTempDir(".test-tmp-guard-", process.cwd()));
  const project = path.join(base, "project");
  const outside = path.join(base, "outside");
  fs.mkdirSync(project);
  fs.mkdirSync(outside);
  return {
    base,
    project,
    outside,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

function workspaceFor(projectRoot: string) {
  return createWorkspace({
    projectRoot,
    tmpDir: os.tmpdir(),
    flavor: currentPathFlavor(),
  });
}

function writeEvent(filePath: string) {
  return {
    type: "tool_call" as const,
    toolCallId: "call-1",
    toolName: "write",
    input: { path: filePath, content: "x" },
  } as any;
}

function editEvent(filePath: string) {
  return {
    type: "tool_call" as const,
    toolCallId: "call-2",
    toolName: "edit",
    input: { path: filePath, edits: [{ oldText: "a", newText: "b" }] },
  } as any;
}

function context(cwd: string) {
  return { cwd } as any;
}

test("allows write/edit inside the project root and leaves normal paths unchanged", async () => {
  const env = createEnv();
  try {
    const event = writeEvent("src/new.txt");
    assert.equal(await guardWriteOrEditToolCall(event, context(env.project)), undefined);
    assert.equal(event.input.path, "src/new.txt");

    const edit = editEvent(path.join(env.project, "existing.txt"));
    assert.equal(await guardWriteOrEditToolCall(edit, context(env.project)), undefined);
    assert.equal(edit.input.path, path.join(env.project, "existing.txt"));
  } finally {
    env.cleanup();
  }
});

test("blocks write/edit outside the project and temp directories", async () => {
  const env = createEnv();
  try {
    for (const event of [
      writeEvent(path.join(env.outside, "new.txt")),
      editEvent(path.join(env.outside, "existing.txt")),
    ]) {
      const result = await guardWriteOrEditToolCall(event, context(env.project));
      assert.equal(result?.block, true);
      assert.match(result?.reason ?? "", /not allowed/);
      assert.match(result?.reason ?? "", /edit_permissions/);
    }
  } finally {
    env.cleanup();
  }
});

test("allows whitelisted files and file URLs while blocking siblings", async () => {
  const env = createEnv();
  try {
    const allowed = path.join(env.outside, "allowed.txt");
    const sibling = path.join(env.outside, "sibling.txt");
    fs.writeFileSync(allowed, "a");
    fs.writeFileSync(sibling, "b");
    await saveConfig(workspaceFor(env.project), { version: 1, whitelist: [allowed] });

    assert.equal(
      await guardWriteOrEditToolCall(writeEvent(allowed), context(env.project)),
      undefined,
    );
    assert.equal(
      await guardWriteOrEditToolCall(editEvent(allowed), context(env.project)),
      undefined,
    );
    assert.equal(
      await guardWriteOrEditToolCall(
        writeEvent(pathToFileURL(allowed).href),
        context(env.project),
      ),
      undefined,
    );

    const blocked = await guardWriteOrEditToolCall(writeEvent(sibling), context(env.project));
    assert.equal(blocked?.block, true);
    assert.match(blocked?.reason ?? "", /not allowed/);
  } finally {
    env.cleanup();
  }
});

test("blocks writes to the protected pi-mxc config file", async () => {
  const env = createEnv();
  try {
    const configPath = getConfigPath(workspaceFor(env.project));
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, "version = 1\nwhitelist = []\n", "utf8");

    for (const event of [writeEvent(configPath), editEvent(configPath)]) {
      const result = await guardWriteOrEditToolCall(event, context(env.project));
      assert.equal(result?.block, true);
      assert.match(result?.reason ?? "", /config file is managed/);
    }
  } finally {
    env.cleanup();
  }
});

test("blocks symlink escapes from the project root", async () => {
  const env = createEnv();
  try {
    const escape = path.join(env.project, "escape");
    fs.symlinkSync(env.outside, escape, process.platform === "win32" ? "junction" : "dir");
    const result = await guardWriteOrEditToolCall(
      writeEvent(path.join(escape, "new.txt")),
      context(env.project),
    );
    assert.equal(result?.block, true);
    assert.match(result?.reason ?? "", /not allowed/);
  } finally {
    env.cleanup();
  }
});

test("blocks dangling symlinks", async () => {
  const env = createEnv();
  try {
    const link = path.join(env.project, "dangling");
    fs.symlinkSync(
      path.join(env.outside, "missing-target"),
      link,
      process.platform === "win32" ? "junction" : "dir",
    );
    const result = await guardWriteOrEditToolCall(writeEvent(link), context(env.project));
    assert.equal(result?.block, true);
    assert.match(result?.reason ?? "", /symlink/i);
  } finally {
    env.cleanup();
  }
});

test("maps Git Bash /tmp paths and rewrites the tool input on Windows", async () => {
  const env = createEnv();
  try {
    const event = writeEvent("/tmp/pi-mxc-guard-test.txt");
    const result = await guardWriteOrEditToolCall(event, context(env.project));
    assert.equal(result, undefined);
    const expected = path.join(fs.realpathSync(os.tmpdir()), "pi-mxc-guard-test.txt");
    if (process.platform === "win32") {
      assert.equal(event.input.path, expected);
    } else {
      assert.equal(event.input.path, "/tmp/pi-mxc-guard-test.txt");
    }
  } finally {
    env.cleanup();
  }
});

test("invalid config is reported and fails safe without widening access", async () => {
  const env = createEnv();
  try {
    const configPath = getConfigPath(workspaceFor(env.project));
    fs.writeFileSync(configPath, "version = 1\nwhitelist = [", "utf8");
    const statuses: Array<[string, string | undefined]> = [];
    const status = createStatusController();
    status.bind({
      setStatus(key: string, text: string | undefined) {
        statuses.push([key, text]);
      },
    });
    const ctx = { cwd: env.project } as any;

    assert.equal(
      await guardWriteOrEditToolCall(writeEvent(path.join(env.project, "ok.txt")), ctx, status),
      undefined,
    );
    assert.ok(
      statuses.some(
        ([key, text]) => key === "pi-mxc" && (text ?? "").includes("Invalid pi-mxc config"),
      ),
    );
    const blocked = await guardWriteOrEditToolCall(
      writeEvent(path.join(env.outside, "blocked.txt")),
      ctx,
      status,
    );
    assert.equal(blocked?.block, true);
    assert.match(blocked?.reason ?? "", /Config error/);
  } finally {
    env.cleanup();
  }
});

test("ignores non-write/edit tools", async () => {
  const env = createEnv();
  try {
    const event = {
      type: "tool_call" as const,
      toolCallId: "call-3",
      toolName: "read",
      input: { path: path.join(env.outside, "x.txt") },
    } as any;
    assert.equal(await guardWriteOrEditToolCall(event, context(env.project)), undefined);
  } finally {
    env.cleanup();
  }
});
