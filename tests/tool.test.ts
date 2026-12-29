import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getConfigPath, loadConfig, saveConfig } from "../src/config.ts";
import type { EditPermissionsResult } from "../src/edit-permissions.ts";
import {
  EDIT_PERMISSIONS_TOOL_NAME,
  createEditPermissionsTool,
} from "../src/tool.ts";
import { createWorkspace } from "../src/workspace.ts";
import { makeTempDir } from "./helpers.ts";

function createTempBase(): string {
  const base = makeTempDir(".test-tmp-", process.cwd());
  fs.mkdirSync(path.join(base, "project"), { recursive: true });
  fs.mkdirSync(path.join(base, "outside"), { recursive: true });
  return base;
}

function workspaceFor(projectRoot: string) {
  return createWorkspace({ projectRoot, tmpDir: os.tmpdir() });
}

type Choice = "allow" | "deny" | "cancel";

function fakeContext(
  cwd: string,
  options: {
    hasUI?: boolean;
    mode?: "tui" | "rpc" | "print" | "json";
    choice?: Choice;
    note?: string;
  } = {},
) {
  let customCalls = 0;
  const ctx = {
    cwd,
    hasUI: options.hasUI ?? true,
    mode: options.mode ?? "tui",
    ui: {
      async custom() {
        customCalls += 1;
        const choice = options.choice ?? "allow";
        if (choice === "allow" || choice === "deny") {
          return {
            kind: "choice",
            value: choice,
            index: choice === "allow" ? 0 : 1,
            ...(options.note !== undefined ? { annotation: options.note } : {}),
          };
        }
        return { kind: "cancel" };
      },
    },
  };
  return { ctx: ctx as any, prompts: () => customCalls };
}

async function execute(
  tool: ReturnType<typeof createEditPermissionsTool>,
  ctx: any,
  params: { paths: string[]; action: string; reason?: string },
) {
  return tool.execute("call-1", params as any, undefined, undefined, ctx);
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  const block = result.content[0];
  return block?.type === "text" ? (block.text ?? "") : "";
}

test("tool metadata and schema expose edit_permissions add/remove", () => {
  const tool = createEditPermissionsTool();
  assert.equal(tool.name, EDIT_PERMISSIONS_TOOL_NAME);
  assert.equal(tool.name, "edit_permissions");
  assert.equal(tool.executionMode, "sequential");
  assert.match(tool.description, /files or directories outside the current working directory and temp directory/);
  assert.match(tool.description, /Choose the appropriate scope/);
  assert.doesNotMatch(tool.description, /narrowest/);
  assert.doesNotMatch(tool.description, /mxc-config/);
  assert.equal(tool.promptGuidelines, undefined);
  assert.ok(tool.parameters);
});

test("tool add approval persists and returns added outcome", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    const { ctx, prompts } = fakeContext(projectRoot, {
      choice: "allow",
      note: "just for the build directory",
    });
    const tool = createEditPermissionsTool();

    const result = await execute(tool, ctx, {
      paths: [outside],
      action: "add",
      reason: "build output",
    });

    assert.equal(prompts(), 1);
    assert.equal(result.isError, undefined);
    const details = result.details as EditPermissionsResult;
    assert.equal(details.ok, true);
    if (!details.ok || details.action !== "add") return;
    assert.equal(details.outcomes[0]!.status, "added");
    assert.equal(details.approvalNote, "just for the build directory");
    assert.deepEqual(details.whitelist, [outside]);
    assert.equal(
      textOf(result),
      `- ${outside}: added\nUser note: "just for the build directory"`,
    );

    const loaded = await loadConfig(workspaceFor(projectRoot));
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    assert.deepEqual(loaded.config.whitelist, [outside]);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("tool add denial is an error result and leaves config untouched", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    const { ctx } = fakeContext(projectRoot, { choice: "deny" });
    const tool = createEditPermissionsTool();

    const result = await execute(tool, ctx, { paths: [outside], action: "add" });

    assert.equal(result.isError, true);
    const details = result.details as EditPermissionsResult;
    assert.equal(details.ok, true);
    if (!details.ok || details.action !== "add") return;
    assert.equal(details.outcomes[0]!.status, "denied");
    assert.equal(fs.existsSync(getConfigPath(workspaceFor(projectRoot))), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("tool add without UI is denied without prompting", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    const { ctx, prompts } = fakeContext(projectRoot, { hasUI: false });
    const tool = createEditPermissionsTool();

    const result = await execute(tool, ctx, { paths: [outside], action: "add" });
    assert.equal(prompts(), 0);
    assert.equal(result.isError, true);
    const details = result.details as EditPermissionsResult;
    assert.equal(details.ok, true);
    if (!details.ok || details.action !== "add") return;
    assert.equal(details.outcomes[0]!.status, "denied");
    assert.match(details.outcomes[0]!.reason ?? "", /No UI available/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("tool add in RPC mode is denied without prompting", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    const { ctx, prompts } = fakeContext(projectRoot, { mode: "rpc" });
    const tool = createEditPermissionsTool();

    const result = await execute(tool, ctx, { paths: [outside], action: "add" });
    assert.equal(prompts(), 0);
    assert.equal(result.isError, true);
    const details = result.details as EditPermissionsResult;
    assert.equal(details.ok, true);
    if (!details.ok || details.action !== "add") return;
    assert.equal(details.outcomes[0]!.status, "denied");
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("tool remove needs no approval and updates config", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    const workspace = workspaceFor(projectRoot);
    await saveConfig(workspace, { version: 1, whitelist: [outside] });
    const { ctx, prompts } = fakeContext(projectRoot);
    const tool = createEditPermissionsTool();

    const result = await execute(tool, ctx, { paths: [outside], action: "remove" });
    assert.equal(prompts(), 0);
    assert.equal(result.isError, undefined);
    const details = result.details as EditPermissionsResult;
    assert.equal(details.ok, true);
    if (!details.ok || details.action !== "remove") return;
    assert.equal(details.outcomes[0]!.status, "removed");
    assert.deepEqual(details.whitelist, []);
    assert.equal(textOf(result), `- ${outside}: removed`);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("tool reports invalid config as an error result", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    const workspace = workspaceFor(projectRoot);
    const configPath = getConfigPath(workspace);
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, "version = 1\nwhitelist = [", "utf8");
    const { ctx } = fakeContext(projectRoot, { choice: "allow" });
    const tool = createEditPermissionsTool();

    const result = await execute(tool, ctx, { paths: [outside], action: "add" });
    assert.equal(result.isError, true);
    const details = result.details as EditPermissionsResult;
    assert.equal(details.ok, false);
    if (details.ok) return;
    assert.equal(details.issues[0]!.code, "parse_error");
    assert.match(textOf(result), /^Config error: \[parse_error\] /);
    assert.equal(fs.readFileSync(configPath, "utf8"), "version = 1\nwhitelist = [");
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
