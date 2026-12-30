import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getConfigPath, loadConfig, saveConfig } from "../src/config.ts";
import type {
  RequestWriteAccessResult,
  RevokeWriteAccessResult,
} from "../src/permissions.ts";
import {
  REQUEST_WRITE_ACCESS_TOOL_NAME,
  REVOKE_WRITE_ACCESS_TOOL_NAME,
  createRequestWriteAccessTool,
  createRevokeWriteAccessTool,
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
  tool: ReturnType<typeof createRequestWriteAccessTool> | ReturnType<typeof createRevokeWriteAccessTool>,
  ctx: any,
  params: { paths: string[]; reason?: string },
) {
  return tool.execute("call-1", params as any, undefined, undefined, ctx);
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  const block = result.content[0];
  return block?.type === "text" ? (block.text ?? "") : "";
}

test("tool metadata exposes request_write_access and revoke_write_access", () => {
  const request = createRequestWriteAccessTool();
  assert.equal(request.name, REQUEST_WRITE_ACCESS_TOOL_NAME);
  assert.equal(request.name, "request_write_access");
  assert.equal(request.executionMode, "sequential");
  assert.match(request.description, /files or directories outside/);
  assert.match(request.description, /Choose the appropriate scope/);
  assert.match(request.description, /granted paths include all descendants/);
  assert.match(request.description, /Requires user approval/);
  assert.doesNotMatch(request.description, /narrowest/);
  assert.equal(request.promptGuidelines, undefined);
  assert.ok(request.parameters);

  const revoke = createRevokeWriteAccessTool();
  assert.equal(revoke.name, REVOKE_WRITE_ACCESS_TOOL_NAME);
  assert.equal(revoke.name, "revoke_write_access");
  assert.equal(revoke.executionMode, "sequential");
  assert.match(revoke.description, /Revoke write access to paths/);
  assert.match(revoke.description, /descendants/);
  assert.equal(revoke.promptGuidelines, undefined);
  assert.ok(revoke.parameters);
});

test("request_write_access tool approves, persists, and formats granted outcome", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    const { ctx, prompts } = fakeContext(projectRoot, {
      choice: "allow",
      note: "just for the build directory",
    });
    const tool = createRequestWriteAccessTool();

    const result = await execute(tool, ctx, {
      paths: [outside],
      reason: "build output",
    });

    assert.equal(prompts(), 1);
    assert.equal(result.isError, undefined);
    const details = result.details as RequestWriteAccessResult;
    assert.equal(details.ok, true);
    if (!details.ok) return;
    assert.deepEqual(details.outcomes, [{ path: outside, status: "granted" }]);
    assert.equal(details.approvalNote, "just for the build directory");
    assert.equal(
      textOf(result),
      `- ${outside}: granted\nUser note: "just for the build directory"`,
    );

    const loaded = await loadConfig(workspaceFor(projectRoot));
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    assert.deepEqual(loaded.config.whitelist, [outside]);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("request_write_access denial is an error result and leaves config untouched", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    const { ctx } = fakeContext(projectRoot, { choice: "deny" });
    const tool = createRequestWriteAccessTool();

    const result = await execute(tool, ctx, { paths: [outside] });

    assert.equal(result.isError, true);
    const details = result.details as RequestWriteAccessResult;
    assert.equal(details.ok, true);
    if (!details.ok) return;
    assert.equal(details.outcomes[0]!.status, "denied");
    assert.equal(fs.existsSync(getConfigPath(workspaceFor(projectRoot))), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("request_write_access without UI or in RPC mode is denied without prompting", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    const tool = createRequestWriteAccessTool();

    for (const options of [{ hasUI: false }, { mode: "rpc" as const }]) {
      const { ctx, prompts } = fakeContext(projectRoot, options);
      const result = await execute(tool, ctx, { paths: [outside] });
      assert.equal(prompts(), 0);
      assert.equal(result.isError, true);
      const details = result.details as RequestWriteAccessResult;
      assert.equal(details.ok, true);
      if (!details.ok) continue;
      assert.equal(details.outcomes[0]!.status, "denied");
      assert.match(details.outcomes[0]!.reason ?? "", /No UI available/);
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("request_write_access formats already writable and rejected outcomes", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const inside = path.join(projectRoot, "ok.txt");
    const deep = path.join(base, "outside", "a", "b");
    const { ctx } = fakeContext(projectRoot, { choice: "allow" });
    const tool = createRequestWriteAccessTool();

    const result = await execute(tool, ctx, { paths: [inside, deep] });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /already writable/);
    assert.match(textOf(result), /rejected/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("request_write_access formats superseded and shadowed outcomes", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    const child = path.join(outside, "child");
    fs.mkdirSync(child);
    const workspace = workspaceFor(projectRoot);
    const { ctx } = fakeContext(projectRoot, { choice: "allow" });
    const tool = createRequestWriteAccessTool();

    const shadowed = await execute(tool, ctx, { paths: [child, outside] });
    assert.equal(shadowed.isError, undefined);
    assert.ok(textOf(shadowed).includes(`- ${child}: granted (via ${outside})`));

    await saveConfig(workspace, { version: 1, whitelist: [child] });
    const superseded = await execute(tool, ctx, { paths: [outside] });
    assert.equal(superseded.isError, undefined);
    assert.match(textOf(superseded), /supersedes /);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("revoke_write_access needs no approval and formats revoked outcome", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    const workspace = workspaceFor(projectRoot);
    await saveConfig(workspace, { version: 1, whitelist: [outside] });
    const { ctx, prompts } = fakeContext(projectRoot);
    const tool = createRevokeWriteAccessTool();

    const result = await execute(tool, ctx, { paths: [outside] });
    assert.equal(prompts(), 0);
    assert.equal(result.isError, undefined);
    const details = result.details as RevokeWriteAccessResult;
    assert.equal(details.ok, true);
    if (!details.ok) return;
    assert.deepEqual(details.outcomes, [
      {
        path: outside,
        status: "revoked",
        removedScopes: [outside],
      },
    ]);
    assert.equal(textOf(result), `- ${outside}: revoked (removed ${outside})`);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("revoke_write_access marks blocked and partial outcomes as errors", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    const child = path.join(outside, "child");
    fs.mkdirSync(child);
    const workspace = workspaceFor(projectRoot);
    await saveConfig(workspace, { version: 1, whitelist: [outside] });
    const { ctx } = fakeContext(projectRoot);
    const tool = createRevokeWriteAccessTool();

    const blocked = await execute(tool, ctx, { paths: [child] });
    assert.equal(blocked.isError, true);
    assert.match(textOf(blocked), /still writable via/);
    assert.match(textOf(blocked), /revoke .* to remove access/);

    const permanently = await execute(tool, ctx, { paths: [projectRoot] });
    assert.equal(permanently.isError, true);
    assert.match(textOf(permanently), /default writable root/);

    const partially = await execute(tool, ctx, { paths: [base] });
    assert.equal(partially.isError, true);
    assert.match(textOf(partially), /partially revoked/);
    assert.match(textOf(partially), /still writable:/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("tools report empty path lists defensively", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const { ctx } = fakeContext(projectRoot, { choice: "allow" });

    const request = await execute(createRequestWriteAccessTool(), ctx, { paths: [] });
    assert.equal(request.isError, undefined);
    assert.equal(textOf(request), "No paths processed.");

    const revoke = await execute(createRevokeWriteAccessTool(), ctx, { paths: [] });
    assert.equal(revoke.isError, undefined);
    assert.equal(textOf(revoke), "No paths processed.");
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("both tools report invalid config as error results without overwriting", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    const workspace = workspaceFor(projectRoot);
    const configPath = getConfigPath(workspace);
    fs.writeFileSync(configPath, "version = 1\nwhitelist = [", "utf8");
    const { ctx } = fakeContext(projectRoot, { choice: "allow" });

    for (const tool of [createRequestWriteAccessTool(), createRevokeWriteAccessTool()]) {
      const result = await execute(tool, ctx, { paths: [outside] });
      assert.equal(result.isError, true);
      const details = result.details as RequestWriteAccessResult | RevokeWriteAccessResult;
      assert.equal(details.ok, false);
      if (details.ok) continue;
      assert.equal(details.issues[0]!.code, "parse_error");
      assert.match(textOf(result), /^Config error: \[parse_error\] /);
    }
    assert.equal(fs.readFileSync(configPath, "utf8"), "version = 1\nwhitelist = [");
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
