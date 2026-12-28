import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CONFIG_HEADER,
  CONFIG_RELATIVE_PATH,
  getConfigPath,
  loadConfig,
  saveConfig,
  serializeConfig,
} from "../src/config.ts";

function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  return (async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-mxc-config-"));
    try {
      await fn(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  })();
}

test("missing config resolves to an empty whitelist", async () => {
  await withTempDir(async (dir) => {
    const result = await loadConfig(dir);
    assert.deepEqual(result.config, { version: 1, whitelist: [] });
    assert.deepEqual(result.errors, []);
    assert.equal(result.exists, false);
    assert.equal(result.path, path.join(dir, CONFIG_RELATIVE_PATH));
  });
});

test("saveConfig writes the managed header, version, and absolute entries", async () => {
  await withTempDir(async (dir) => {
    const first = path.join(dir, "shared");
    const second = path.join(dir, "scratch");
    fs.mkdirSync(first, { recursive: true });
    fs.mkdirSync(second, { recursive: true });

    const saved = await saveConfig(dir, [first, second]);
    assert.deepEqual(saved, { version: 1, whitelist: [first, second] });

    const raw = fs.readFileSync(getConfigPath(dir), "utf8");
    assert.ok(raw.startsWith(`${CONFIG_HEADER}\n`));
    assert.ok(raw.includes("version = 1"));
    assert.ok(raw.includes(first.replace(/\\/g, "\\\\")));
    assert.ok(raw.includes(second.replace(/\\/g, "\\\\")));

    const loaded = await loadConfig(dir);
    assert.deepEqual(loaded.errors, []);
    assert.equal(loaded.exists, true);
    assert.deepEqual(loaded.config.whitelist, [first, second]);
  });
});

test("serializeConfig round-trips through the TOML parser", async () => {
  await withTempDir(async (dir) => {
    const weird = path.join(dir, 'with "quotes"');
    const text = serializeConfig({ version: 1, whitelist: [weird] });
    await fs.promises.mkdir(path.join(dir, ".pi"), { recursive: true });
    await fs.promises.writeFile(getConfigPath(dir), text, "utf8");
    const loaded = await loadConfig(dir);
    assert.deepEqual(loaded.errors, []);
    assert.deepEqual(loaded.config.whitelist, [weird]);
  });
});

test("empty whitelist serializes as an empty array", async () => {
  await withTempDir(async (dir) => {
    const saved = await saveConfig(dir, []);
    assert.deepEqual(saved.whitelist, []);
    const loaded = await loadConfig(dir);
    assert.deepEqual(loaded.errors, []);
    assert.deepEqual(loaded.config.whitelist, []);
  });
});

test("saveConfig normalizes separators and dedupes entries", async () => {
  await withTempDir(async (dir) => {
    const target = path.join(dir, "shared");
    fs.mkdirSync(target, { recursive: true });
    const variants = [`${target}${path.sep}`];
    if (process.platform === "win32") variants.push(target.toUpperCase());
    const saved = await saveConfig(dir, [target, ...variants]);
    assert.deepEqual(saved.whitelist, [target]);

    const loaded = await loadConfig(dir);
    assert.deepEqual(loaded.config.whitelist, [target]);
  });
});

test("invalid TOML fails safe with an empty whitelist and an error", async () => {
  await withTempDir(async (dir) => {
    await fs.promises.mkdir(path.join(dir, ".pi"), { recursive: true });
    await fs.promises.writeFile(getConfigPath(dir), "version = [", "utf8");
    const loaded = await loadConfig(dir);
    assert.equal(loaded.exists, true);
    assert.deepEqual(loaded.config.whitelist, []);
    assert.equal(loaded.errors.length, 1);
    assert.match(loaded.errors[0]!, /Invalid TOML/);
  });
});

test("relative whitelist entries are rejected", async () => {
  await withTempDir(async (dir) => {
    await fs.promises.mkdir(path.join(dir, ".pi"), { recursive: true });
    await fs.promises.writeFile(
      getConfigPath(dir),
      `version = 1\nwhitelist = ["relative/path"]\n`,
      "utf8",
    );
    const loaded = await loadConfig(dir);
    assert.deepEqual(loaded.config.whitelist, []);
    assert.equal(loaded.errors.length, 1);
    assert.match(loaded.errors[0]!, /must be an absolute path/);
  });
});

test("unknown keys and wrong versions fail safe", async () => {
  await withTempDir(async (dir) => {
    await fs.promises.mkdir(path.join(dir, ".pi"), { recursive: true });
    await fs.promises.writeFile(
      getConfigPath(dir),
      `version = 2\nwhiteList = []\n`,
      "utf8",
    );
    const loaded = await loadConfig(dir);
    assert.deepEqual(loaded.config.whitelist, []);
    assert.equal(loaded.errors.length, 2);
    assert.ok(loaded.errors.some((error) => /Unknown config key "whiteList"/.test(error)));
    assert.ok(loaded.errors.some((error) => /version/.test(error)));
  });
});

test("non-string whitelist entries fail safe", async () => {
  await withTempDir(async (dir) => {
    await fs.promises.mkdir(path.join(dir, ".pi"), { recursive: true });
    await fs.promises.writeFile(
      getConfigPath(dir),
      `version = 1\nwhitelist = ["${path.join(dir, "ok").replace(/\\/g, "\\\\")}", 42]\n`,
      "utf8",
    );
    const loaded = await loadConfig(dir);
    assert.deepEqual(loaded.config.whitelist, []);
    assert.equal(loaded.errors.length, 1);
    assert.match(loaded.errors[0]!, /whitelist\[1\] must be a string/);
  });
});

test("whitelist must be an array", async () => {
  await withTempDir(async (dir) => {
    await fs.promises.mkdir(path.join(dir, ".pi"), { recursive: true });
    await fs.promises.writeFile(getConfigPath(dir), `version = 1\nwhitelist = "x"\n`, "utf8");
    const loaded = await loadConfig(dir);
    assert.deepEqual(loaded.config.whitelist, []);
    assert.equal(loaded.errors.length, 1);
    assert.match(loaded.errors[0]!, /must be an array/);
  });
});
