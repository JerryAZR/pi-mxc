import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  CONFIG_HEADER,
  emptyConfig,
  ensureConfigExists,
  getConfigPath,
  loadConfig,
  saveConfig,
  serializeConfig,
  updateConfig,
  type MxcConfig,
} from "../src/config.ts";
import { normalizeStoredAbsolutePath } from "../src/paths.ts";
import { createWorkspace } from "../src/workspace.ts";
import { withTempDir } from "./helpers.ts";

function workspaceFor(dir: string) {
  return createWorkspace({ projectRoot: dir, tmpDir: path.join(dir, "tmp") });
}

test("missing config resolves to an empty whitelist", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    const result = await loadConfig(workspace);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.config, emptyConfig());
    assert.equal(result.exists, false);
    assert.equal(result.path, getConfigPath(workspace));
  });
});

test("saveConfig writes the managed header, version, and absolute entries", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    const first = path.join(dir, "shared");
    const second = path.join(dir, "scratch");
    fs.mkdirSync(first, { recursive: true });
    fs.mkdirSync(second, { recursive: true });
    const config: MxcConfig = { version: 1, whitelist: [first, second] };

    const saved = await saveConfig(workspace, config);
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    assert.deepEqual(saved.config, config);

    const raw = fs.readFileSync(getConfigPath(workspace), "utf8");
    assert.ok(raw.startsWith(`${CONFIG_HEADER}\n`));
    assert.ok(raw.includes("version = 1"));
    assert.ok(raw.includes(first.replace(/\\/g, "\\\\")));
    assert.ok(raw.includes(second.replace(/\\/g, "\\\\")));

    const loaded = await loadConfig(workspace);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    assert.equal(loaded.exists, true);
    assert.deepEqual(loaded.config.whitelist, [first, second]);
  });
});

test("serializeConfig round-trips paths with quotes, controls, backslashes, and unicode", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    const entries = [
      path.join(dir, 'with "quotes"'),
      path.join(dir, "tab\there"),
      path.join(dir, "newline\nhere"),
      path.join(dir, "del\u007fhere"),
      path.join(dir, "back\\slash"),
      path.join(dir, "emoji-😀"),
    ];
    const expected = entries.map((entry) =>
      normalizeStoredAbsolutePath(entry, workspace.flavor),
    );
    const config: MxcConfig = { version: 1, whitelist: entries };

    fs.writeFileSync(getConfigPath(workspace), serializeConfig(config), "utf8");
    const loaded = await loadConfig(workspace);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    assert.deepEqual(loaded.config.whitelist, expected);
  });
});

test("empty whitelist serializes as an empty array", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    const saved = await saveConfig(workspace, emptyConfig());
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    assert.deepEqual(saved.config.whitelist, []);
    const loaded = await loadConfig(workspace);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    assert.deepEqual(loaded.config.whitelist, []);
  });
});

test("saveConfig normalizes separators and dedupes entries", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    const target = path.join(dir, "shared");
    fs.mkdirSync(target, { recursive: true });
    const variants = [`${target}${path.sep}`];
    if (process.platform === "win32") variants.push(target.toUpperCase());
    const saved = await saveConfig(workspace, { version: 1, whitelist: [target, ...variants] });
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    assert.deepEqual(saved.config.whitelist, [target]);

    const loaded = await loadConfig(workspace);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    assert.deepEqual(loaded.config.whitelist, [target]);
  });
});

test("saveConfig rejects an unsupported version without writing", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    const saved = await saveConfig(workspace, {
      version: 2 as unknown as 1,
      whitelist: [],
    });
    assert.equal(saved.ok, false);
    if (saved.ok) return;
    assert.equal(saved.issues[0]!.code, "unsupported_version");
    assert.equal(fs.existsSync(getConfigPath(workspace)), false);
  });
});

test("saveConfig refuses non-absolute entries", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    const saved = await saveConfig(workspace, { version: 1, whitelist: ["relative/path"] });
    assert.equal(saved.ok, false);
    if (saved.ok) return;
    assert.equal(saved.issues[0]!.code, "invalid_path");
    assert.equal(fs.existsSync(getConfigPath(workspace)), false);
  });
});

test("invalid TOML returns a parse_error issue", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    fs.writeFileSync(getConfigPath(workspace), "version = [", "utf8");
    const loaded = await loadConfig(workspace);
    assert.equal(loaded.ok, false);
    if (loaded.ok) return;
    assert.equal(loaded.issues.length, 1);
    assert.equal(loaded.issues[0]!.code, "parse_error");
  });
});

test("relative whitelist entries return invalid_path issues", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    fs.writeFileSync(
      getConfigPath(workspace),
      `version = 1\nwhitelist = ["relative/path"]\n`,
      "utf8",
    );
    const loaded = await loadConfig(workspace);
    assert.equal(loaded.ok, false);
    if (loaded.ok) return;
    assert.equal(loaded.issues.length, 1);
    assert.equal(loaded.issues[0]!.code, "invalid_path");
  });
});

test("unknown keys and wrong versions report structured issues", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    fs.writeFileSync(getConfigPath(workspace), `version = 2\nwhiteList = []\n`, "utf8");
    const loaded = await loadConfig(workspace);
    assert.equal(loaded.ok, false);
    if (loaded.ok) return;
    assert.equal(loaded.issues.length, 2);
    assert.ok(loaded.issues.some((issue) => issue.code === "unknown_key" && issue.key === "whiteList"));
    assert.ok(loaded.issues.some((issue) => issue.code === "unsupported_version" && issue.key === "version"));
  });
});

test("non-string whitelist entries report invalid_type issues", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    const okPath = path.join(dir, "ok").replace(/\\/g, "\\\\");
    fs.writeFileSync(
      getConfigPath(workspace),
      `version = 1\nwhitelist = ["${okPath}", 42]\n`,
      "utf8",
    );
    const loaded = await loadConfig(workspace);
    assert.equal(loaded.ok, false);
    if (loaded.ok) return;
    assert.equal(loaded.issues.length, 1);
    assert.equal(loaded.issues[0]!.code, "invalid_type");
    assert.equal(loaded.issues[0]!.index, 1);
  });
});

test("whitelist must be an array", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    fs.writeFileSync(getConfigPath(workspace), `version = 1\nwhitelist = "x"\n`, "utf8");
    const loaded = await loadConfig(workspace);
    assert.equal(loaded.ok, false);
    if (loaded.ok) return;
    assert.equal(loaded.issues.length, 1);
    assert.equal(loaded.issues[0]!.code, "invalid_type");
    assert.equal(loaded.issues[0]!.key, "whitelist");
  });
});

test("updateConfig loads, mutates, and saves under the config API", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    const first = path.join(dir, "first");
    const second = path.join(dir, "second");
    fs.mkdirSync(first, { recursive: true });
    fs.mkdirSync(second, { recursive: true });
    await saveConfig(workspace, { version: 1, whitelist: [first] });

    const updated = await updateConfig(workspace, (current) => ({
      ...current,
      whitelist: [...current.whitelist, second],
    }));
    assert.equal(updated.ok, true);
    if (!updated.ok) return;
    assert.deepEqual(updated.config.whitelist, [first, second]);

    const loaded = await loadConfig(workspace);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    assert.deepEqual(loaded.config.whitelist, [first, second]);
  });
});

test("updateConfig returning null skips writing", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    const configPath = getConfigPath(workspace);
    const custom = `${CONFIG_HEADER}\n# keep me\nversion = 1\nwhitelist = []\n`;
    fs.writeFileSync(configPath, custom, "utf8");

    let called = false;
    const result = await updateConfig(workspace, (current) => {
      called = true;
      assert.deepEqual(current.whitelist, []);
      return null;
    });
    assert.equal(called, true);
    assert.equal(result.ok, true);
    assert.equal(fs.readFileSync(configPath, "utf8"), custom);
  });
});

test("updateConfig does not mutate invalid config", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    fs.writeFileSync(getConfigPath(workspace), "version = 1\nwhitelist = [", "utf8");

    let called = false;
    const result = await updateConfig(workspace, (current) => {
      called = true;
      return current;
    });
    assert.equal(called, false);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.issues[0]!.code, "parse_error");
  });
});

test("ensureConfigExists materializes an empty config once and preserves existing files", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    const configPath = getConfigPath(workspace);

    assert.deepEqual(await ensureConfigExists(workspace), []);
    const raw = fs.readFileSync(configPath, "utf8");
    assert.ok(raw.startsWith(`${CONFIG_HEADER}\n`));
    assert.equal(raw.includes("version = 1"), true);

    const allowed = path.join(dir, "allowed");
    const existing = serializeConfig({ version: 1, whitelist: [allowed] });
    fs.writeFileSync(configPath, existing, "utf8");
    assert.deepEqual(await ensureConfigExists(workspace), []);
    assert.equal(fs.readFileSync(configPath, "utf8"), existing);
  });
});

test("ensureConfigExists leaves invalid config untouched without reporting it", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    const configPath = getConfigPath(workspace);
    const invalid = "version = 1\nwhitelist = [";
    fs.writeFileSync(configPath, invalid, "utf8");

    assert.deepEqual(await ensureConfigExists(workspace), []);
    assert.equal(fs.readFileSync(configPath, "utf8"), invalid);
  });
});

test("ensureConfigExists reports inability to create a missing config", async () => {
  await withTempDir(async (dir) => {
    const workspace = createWorkspace({
      projectRoot: path.join(dir, "missing-project"),
      tmpDir: path.join(dir, "tmp"),
    });
    const issues = await ensureConfigExists(workspace);
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.code, "write_error");
  });
});

test("config symlinks are treated as invalid and never modified", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    const configPath = getConfigPath(workspace);
    const target = path.join(dir, "target.toml");
    fs.writeFileSync(target, serializeConfig(emptyConfig()), "utf8");
    try {
      fs.symlinkSync(target, configPath);
    } catch {
      return;
    }

    const loaded = await loadConfig(workspace);
    assert.equal(loaded.ok, false);
    if (loaded.ok) return;
    assert.equal(loaded.issues[0]?.code, "symlink");
    assert.equal(
      fs.readFileSync(target, "utf8"),
      serializeConfig(emptyConfig()),
    );

    const saved = await saveConfig(workspace, { version: 1, whitelist: [target] });
    assert.equal(saved.ok, false);
    if (saved.ok) return;
    assert.equal(saved.issues[0]?.code, "symlink");

    assert.deepEqual(await ensureConfigExists(workspace), []);
    assert.equal(
      fs.readFileSync(target, "utf8"),
      serializeConfig(emptyConfig()),
    );
  });
});

test("config path must be a regular file", async () => {
  await withTempDir(async (dir) => {
    const workspace = workspaceFor(dir);
    const configPath = getConfigPath(workspace);
    fs.mkdirSync(configPath);

    const loaded = await loadConfig(workspace);
    assert.equal(loaded.ok, false);
    if (loaded.ok) return;
    assert.equal(loaded.issues[0]?.code, "invalid_path");
    assert.match(loaded.issues[0]?.message ?? "", /regular file/i);

    const saved = await saveConfig(workspace, emptyConfig());
    assert.equal(saved.ok, false);
    if (saved.ok) return;
    assert.equal(saved.issues[0]?.code, "invalid_path");
  });
});
