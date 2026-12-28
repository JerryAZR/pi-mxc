import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getConfigPath, loadConfig, saveConfig } from "../src/config.ts";
import {
  editPermissions,
  type ApprovalRequest,
  type EditPermissionsResult,
} from "../src/edit-permissions.ts";

interface TestEnv {
  base: string;
  projectRoot: string;
  tmpDir: string;
  outside: string;
  other: string;
  cleanup(): void;
}

function createEnv(): TestEnv {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-mxc-perm-"));
  const projectRoot = path.join(base, "project");
  const tmpDir = path.join(base, "tmp");
  const outside = path.join(base, "outside");
  const other = path.join(base, "other");
  for (const dir of [projectRoot, tmpDir, outside, other]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return {
    base,
    projectRoot,
    tmpDir,
    outside,
    other,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

async function withEnv(fn: (env: TestEnv) => Promise<void>): Promise<void> {
  const env = createEnv();
  try {
    await fn(env);
  } finally {
    env.cleanup();
  }
}

function runAdd(env: TestEnv, paths: string[], options: {
  reason?: string;
  cwd?: string;
  confirm?: (request: ApprovalRequest) => Promise<boolean>;
  signal?: AbortSignal;
} = {}): Promise<EditPermissionsResult> {
  return editPermissions({
    projectRoot: env.projectRoot,
    cwd: options.cwd ?? env.projectRoot,
    paths,
    action: "add",
    reason: options.reason,
    signal: options.signal,
    confirmApproval: options.confirm,
    tmpDir: env.tmpDir,
  });
}

function runRemove(env: TestEnv, paths: string[], options: { cwd?: string } = {}): Promise<EditPermissionsResult> {
  return editPermissions({
    projectRoot: env.projectRoot,
    cwd: options.cwd ?? env.projectRoot,
    paths,
    action: "remove",
    tmpDir: env.tmpDir,
  });
}

test("add prompts once, persists on approval, and returns effective whitelist", async () => {
  await withEnv(async (env) => {
    const requests: ApprovalRequest[] = [];
    const result = await runAdd(env, [env.outside], {
      reason: "shared build output",
      confirm: async (request) => {
        requests.push(request);
        return true;
      },
    });

    assert.equal(requests.length, 1);
    assert.match(requests[0]!.title, /Allow write access/);
    assert.match(requests[0]!.message, new RegExp(env.outside.replace(/\\/g, "\\\\")));
    assert.match(requests[0]!.message, /shared build output/);
    assert.deepEqual(requests[0]!.paths, [env.outside]);
    assert.equal(requests[0]!.reason, "shared build output");

    assert.equal(result.outcomes.length, 1);
    assert.equal(result.outcomes[0]!.status, "added");
    assert.equal(result.outcomes[0]!.path, env.outside);
    assert.deepEqual(result.whitelist, [env.outside]);
    assert.equal(result.configError, undefined);

    const loaded = await loadConfig(env.projectRoot);
    assert.deepEqual(loaded.errors, []);
    assert.deepEqual(loaded.config.whitelist, [env.outside]);
  });
});

test("add denied by user does not write config", async () => {
  await withEnv(async (env) => {
    const result = await runAdd(env, [env.outside], { confirm: async () => false });
    assert.equal(result.outcomes.length, 1);
    assert.equal(result.outcomes[0]!.status, "denied");
    assert.match(result.outcomes[0]!.reason ?? "", /No UI available|denied|Approval/i);
    assert.deepEqual(result.whitelist, []);
    assert.equal(fs.existsSync(getConfigPath(env.projectRoot)), false);
  });
});

test("add without approval UI is denied", async () => {
  await withEnv(async (env) => {
    const result = await runAdd(env, [env.outside]);
    assert.equal(result.outcomes[0]!.status, "denied");
    assert.match(result.outcomes[0]!.reason ?? "", /No UI available/);
    assert.equal(fs.existsSync(getConfigPath(env.projectRoot)), false);
  });
});

test("already writable defaults and whitelist entries are no-ops with no prompt", async () => {
  await withEnv(async (env) => {
    await saveConfig(env.projectRoot, [env.outside]);
    const nested = path.join(env.outside, "nested");
    const projectSub = path.join(env.projectRoot, "src");
    const tempSub = path.join(env.tmpDir, "work");
    let prompts = 0;

    const result = await runAdd(env, [projectSub, tempSub, env.outside, nested], {
      confirm: async () => {
        prompts += 1;
        return true;
      },
    });

    assert.equal(prompts, 0);
    assert.equal(result.outcomes.length, 4);
    for (const outcome of result.outcomes) {
      assert.equal(outcome.status, "already_allowed");
    }
    assert.deepEqual(result.whitelist, [env.outside]);
  });
});

test("add rejects existing files and non-directory paths without prompting", async () => {
  await withEnv(async (env) => {
    const file = path.join(env.outside, "file.txt");
    fs.writeFileSync(file, "x");
    let prompts = 0;
    const result = await runAdd(env, [file], {
      confirm: async () => {
        prompts += 1;
        return true;
      },
    });
    assert.equal(prompts, 0);
    assert.equal(result.outcomes[0]!.status, "rejected");
    assert.match(result.outcomes[0]!.reason ?? "", /must be directories/);
    assert.equal(fs.existsSync(getConfigPath(env.projectRoot)), false);
  });
});

test("add allows a nonexistent directory when its immediate parent exists", async () => {
  await withEnv(async (env) => {
    const missing = path.join(env.outside, "newdir");
    const requests: ApprovalRequest[] = [];
    const result = await runAdd(env, [missing], {
      confirm: async (request) => {
        requests.push(request);
        return true;
      },
    });

    assert.equal(requests.length, 1);
    assert.match(requests[0]!.message, /does not exist yet/);
    assert.equal(result.outcomes[0]!.status, "added");
    assert.deepEqual(result.whitelist, [missing]);
  });
});

test("add rejects a nonexistent directory when ancestor directories are missing", async () => {
  await withEnv(async (env) => {
    const deep = path.join(env.outside, "a", "b", "c");
    let prompts = 0;
    const result = await runAdd(env, [deep], {
      confirm: async () => {
        prompts += 1;
        return true;
      },
    });

    assert.equal(prompts, 0);
    assert.equal(result.outcomes[0]!.status, "rejected");
    assert.match(result.outcomes[0]!.reason ?? "", /Parent directory does not exist/);
    assert.match(result.outcomes[0]!.reason ?? "", new RegExp(env.outside.replace(/\\/g, "\\\\")));
    assert.deepEqual(result.whitelist, []);
  });
});

test("mixed add preserves input order and only prompts for candidates", async () => {
  await withEnv(async (env) => {
    const projectSub = path.join(env.projectRoot, "src");
    const file = path.join(env.outside, "file.txt");
    fs.writeFileSync(file, "x");
    const requests: ApprovalRequest[] = [];

    const result = await runAdd(env, [projectSub, env.outside, file], {
      confirm: async (request) => {
        requests.push(request);
        return true;
      },
    });

    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0]!.paths, [env.outside]);
    assert.deepEqual(
      result.outcomes.map((outcome) => outcome.status),
      ["already_allowed", "added", "rejected"],
    );
    assert.deepEqual(result.whitelist, [env.outside]);
  });
});

test("duplicate input paths produce one outcome", async () => {
  await withEnv(async (env) => {
    const result = await runAdd(env, [env.outside, env.outside], { confirm: async () => true });
    assert.equal(result.outcomes.length, 1);
    assert.equal(result.outcomes[0]!.status, "added");
  });
});

test("relative input paths resolve against cwd and are stored absolute", async () => {
  await withEnv(async (env) => {
    const cwd = path.join(env.projectRoot, "nested", "dir");
    fs.mkdirSync(cwd, { recursive: true });
    const shared = path.join(env.base, "shared");
    fs.mkdirSync(shared, { recursive: true });
    const requests: ApprovalRequest[] = [];

    const result = await runAdd(env, [path.join("..", "..", "..", "shared")], {
      cwd,
      confirm: async (request) => {
        requests.push(request);
        return true;
      },
    });

    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0]!.paths, [shared]);
    assert.equal(result.outcomes[0]!.path, shared);
    assert.equal(result.outcomes[0]!.status, "added");

    const loaded = await loadConfig(env.projectRoot);
    assert.deepEqual(loaded.config.whitelist, [shared]);
    assert.ok(path.isAbsolute(loaded.config.whitelist[0]!));
  });
});

test("aborted add is denied without prompting", async () => {
  await withEnv(async (env) => {
    const controller = new AbortController();
    controller.abort();
    let prompts = 0;
    const result = await runAdd(env, [env.outside], {
      signal: controller.signal,
      confirm: async () => {
        prompts += 1;
        return true;
      },
    });
    assert.equal(prompts, 0);
    assert.equal(result.outcomes[0]!.status, "denied");
    assert.match(result.outcomes[0]!.reason ?? "", /aborted/i);
    assert.deepEqual(result.whitelist, []);
  });
});

test("remove deletes entries without approval and preserves other entries", async () => {
  await withEnv(async (env) => {
    await saveConfig(env.projectRoot, [env.outside, env.other]);
    const result = await runRemove(env, [env.outside]);
    assert.equal(result.outcomes.length, 1);
    assert.equal(result.outcomes[0]!.status, "removed");
    assert.deepEqual(result.whitelist, [env.other]);

    const loaded = await loadConfig(env.projectRoot);
    assert.deepEqual(loaded.config.whitelist, [env.other]);
  });
});

test("removing a path covered by defaults reports that it stays writable", async () => {
  await withEnv(async (env) => {
    const projectSub = path.join(env.projectRoot, "src");
    fs.mkdirSync(projectSub, { recursive: true });
    await saveConfig(env.projectRoot, [projectSub]);
    const result = await runRemove(env, [projectSub]);
    assert.equal(result.outcomes[0]!.status, "removed");
    assert.match(result.outcomes[0]!.note ?? "", /Still writable by default/);
    assert.deepEqual(result.whitelist, []);
  });
});

test("removing an absent entry reports not_found without writing", async () => {
  await withEnv(async (env) => {
    await saveConfig(env.projectRoot, [env.other]);
    const result = await runRemove(env, [env.outside]);
    assert.equal(result.outcomes[0]!.status, "not_found");
    assert.deepEqual(result.whitelist, [env.other]);
    const loaded = await loadConfig(env.projectRoot);
    assert.deepEqual(loaded.config.whitelist, [env.other]);
  });
});

test("invalid config blocks add and remove without overwriting the file", async () => {
  await withEnv(async (env) => {
    const configPath = getConfigPath(env.projectRoot);
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, "version = 1\nwhitelist = [", "utf8");

    const addResult = await runAdd(env, [env.outside], { confirm: async () => true });
    assert.equal(addResult.outcomes[0]!.status, "rejected");
    assert.ok(addResult.configError);
    assert.match(addResult.outcomes[0]!.reason ?? "", /Invalid permission config/);
    assert.equal(fs.readFileSync(configPath, "utf8"), "version = 1\nwhitelist = [");

    const removeResult = await runRemove(env, [env.outside]);
    assert.equal(removeResult.outcomes[0]!.status, "rejected");
    assert.ok(removeResult.configError);
    assert.equal(fs.readFileSync(configPath, "utf8"), "version = 1\nwhitelist = [");
  });
});

test("empty path list is a no-op", async () => {
  await withEnv(async (env) => {
    const result = await runAdd(env, [], { confirm: async () => true });
    assert.deepEqual(result.outcomes, []);
    assert.deepEqual(result.whitelist, []);
    assert.equal(fs.existsSync(getConfigPath(env.projectRoot)), false);
  });
});
