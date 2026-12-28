import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { getConfigPath, loadConfig, saveConfig } from "../src/config.ts";
import {
  EDIT_PERMISSIONS_TOOL_NAME,
  createEditPermissionsTool,
} from "../src/tool.ts";
import type { EditPermissionsResult } from "../src/edit-permissions.ts";

function createTempBase(): string {
  const base = fs.mkdtempSync(path.join(process.cwd(), ".test-tmp-"));
  fs.mkdirSync(path.join(base, "project"), { recursive: true });
  fs.mkdirSync(path.join(base, "outside"), { recursive: true });
  return base;
}

function fakeContext(cwd: string, options: {
  hasUI?: boolean;
  confirm?: (title: string, message: string) => Promise<boolean>;
} = {}) {
  const prompts: Array<{ title: string; message: string }> = [];
  const hasUI = options.hasUI ?? true;
  const ctx = {
    cwd,
    hasUI,
    ui: {
      async confirm(title: string, message: string) {
        prompts.push({ title, message });
        if (!options.confirm) throw new Error("unexpected confirm");
        return options.confirm(title, message);
      },
    },
  };
  return { ctx: ctx as any, prompts };
}

async function execute(
  tool: ReturnType<typeof createEditPermissionsTool>,
  ctx: any,
  params: { paths: string[]; action: string; reason?: string },
) {
  return tool.execute("call-1", params as any, undefined, undefined, ctx);
}

test("tool metadata and schema expose edit_permissions add/remove", () => {
  const tool = createEditPermissionsTool();
  assert.equal(tool.name, EDIT_PERMISSIONS_TOOL_NAME);
  assert.equal(tool.name, "edit_permissions");
  assert.equal(tool.executionMode, "sequential");
  assert.ok(tool.parameters);
});

test("tool add approval persists and returns added outcome", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    const { ctx, prompts } = fakeContext(projectRoot, { confirm: async () => true });
    const tool = createEditPermissionsTool();

    const result = await execute(tool, ctx, {
      paths: [outside],
      action: "add",
      reason: "build output",
    });

    assert.equal(prompts.length, 1);
    assert.match(prompts[0]!.message, /build output/);
    assert.equal(result.isError, undefined);
    const details = result.details as EditPermissionsResult;
    assert.equal(details.outcomes[0]!.status, "added");
    assert.deepEqual(details.whitelist, [outside]);
    assert.match(result.content[0]!.type === "text" ? result.content[0]!.text : "", /added/);
    assert.match(
      result.content[0]!.type === "text" ? result.content[0]!.text : "",
      /Effective whitelist/,
    );

    const loaded = await loadConfig(projectRoot);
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
    const { ctx } = fakeContext(projectRoot, { confirm: async () => false });
    const tool = createEditPermissionsTool();

    const result = await execute(tool, ctx, { paths: [outside], action: "add" });

    assert.equal(result.isError, true);
    const details = result.details as EditPermissionsResult;
    assert.equal(details.outcomes[0]!.status, "denied");
    assert.equal(fs.existsSync(getConfigPath(projectRoot)), false);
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
    assert.equal(prompts.length, 0);
    assert.equal(result.isError, true);
    const details = result.details as EditPermissionsResult;
    assert.equal(details.outcomes[0]!.status, "denied");
    assert.match(details.outcomes[0]!.reason ?? "", /No UI available/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("tool remove needs no approval and updates config", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    await saveConfig(projectRoot, [outside]);
    const { ctx, prompts } = fakeContext(projectRoot);
    const tool = createEditPermissionsTool();

    const result = await execute(tool, ctx, { paths: [outside], action: "remove" });
    assert.equal(prompts.length, 0);
    assert.equal(result.isError, undefined);
    const details = result.details as EditPermissionsResult;
    assert.equal(details.outcomes[0]!.status, "removed");
    assert.deepEqual(details.whitelist, []);
    assert.match(result.content[0]!.type === "text" ? result.content[0]!.text : "", /removed/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("tool reports invalid config as an error result", async () => {
  const base = createTempBase();
  try {
    const projectRoot = path.join(base, "project");
    const outside = path.join(base, "outside");
    const configPath = getConfigPath(projectRoot);
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, "version = 1\nwhitelist = [", "utf8");
    const { ctx } = fakeContext(projectRoot, { confirm: async () => true });
    const tool = createEditPermissionsTool();

    const result = await execute(tool, ctx, { paths: [outside], action: "add" });
    assert.equal(result.isError, true);
    const details = result.details as EditPermissionsResult;
    assert.ok(details.configError);
    assert.equal(details.outcomes[0]!.status, "rejected");
    assert.equal(fs.readFileSync(configPath, "utf8"), "version = 1\nwhitelist = [");
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
