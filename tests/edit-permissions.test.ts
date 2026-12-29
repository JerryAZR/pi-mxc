import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import type { ApprovalDecision, ApprovalRequest } from "../src/approval.ts";
import { getConfigPath, loadConfig, saveConfig } from "../src/config.ts";
import {
  editPermissions,
  type EditPermissionsResult,
} from "../src/edit-permissions.ts";
import { createWorkspace, type Workspace } from "../src/workspace.ts";
import { makeTempDir } from "./helpers.ts";

interface TestEnv {
  base: string;
  projectRoot: string;
  tmpDir: string;
  outside: string;
  other: string;
  workspace: Workspace;
  cleanup(): void;
}

function createEnv(): TestEnv {
  const base = makeTempDir("pi-mxc-perm-");
  const projectRoot = path.join(base, "project");
  const tmpDir = path.join(base, "tmp");
  const outside = path.join(base, "outside");
  const other = path.join(base, "other");
  for (const dir of [projectRoot, tmpDir, outside, other]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const workspace = createWorkspace({ projectRoot, cwd: projectRoot, tmpDir });
  return {
    base,
    projectRoot,
    tmpDir,
    outside,
    other,
    workspace,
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

function runAdd(
  env: TestEnv,
  paths: string[],
  options: {
    reason?: string;
    workspace?: Workspace;
    confirm?: (request: ApprovalRequest) => Promise<ApprovalDecision>;
    signal?: AbortSignal;
  } = {},
): Promise<EditPermissionsResult> {
  return editPermissions({
    workspace: options.workspace ?? env.workspace,
    paths,
    action: "add",
    reason: options.reason,
    signal: options.signal,
    confirmApproval: options.confirm,
  });
}

function runRemove(
  env: TestEnv,
  paths: string[],
  options: { workspace?: Workspace } = {},
): Promise<EditPermissionsResult> {
  return editPermissions({
    workspace: options.workspace ?? env.workspace,
    paths,
    action: "remove",
  });
}

test("add prompts once, persists on approval, and returns effective whitelist", async () => {
  await withEnv(async (env) => {
    const requests: ApprovalRequest[] = [];
    const result = await runAdd(env, [env.outside], {
      reason: "shared build output",
      confirm: async (request) => {
        requests.push(request);
        return { approved: true };
      },
    });

    assert.equal(requests.length, 1);
    assert.match(requests[0]!.title, /Allow write access/);
    assert.match(requests[0]!.message, new RegExp(env.outside.replace(/\\/g, "\\\\")));
    assert.match(requests[0]!.message, /shared build output/);

    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "add") return;
    assert.equal(result.outcomes.length, 1);
    assert.deepEqual(result.outcomes[0], { path: env.outside, status: "added" });
    assert.deepEqual(result.whitelist, [env.outside]);

    const loaded = await loadConfig(env.workspace);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    assert.deepEqual(loaded.config.whitelist, [env.outside]);
  });
});

test("approval note is preserved on approved and denied results", async () => {
  await withEnv(async (env) => {
    const approved = await runAdd(env, [env.outside], {
      confirm: async () => ({ approved: true, note: "only for this build" }),
    });
    assert.equal(approved.ok, true);
    if (!approved.ok || approved.action !== "add") return;
    assert.equal(approved.approvalNote, "only for this build");
    assert.equal(approved.outcomes[0]!.status, "added");

    const denied = await runAdd(env, [env.other], {
      confirm: async () => ({ approved: false, note: "use the temp dir instead" }),
    });
    assert.equal(denied.ok, true);
    if (!denied.ok || denied.action !== "add") return;
    assert.equal(denied.approvalNote, "use the temp dir instead");
    assert.equal(denied.outcomes[0]!.status, "denied");
    assert.deepEqual(denied.whitelist, [env.outside]);
  });
});

test("add denied by user does not write config", async () => {
  await withEnv(async (env) => {
    const result = await runAdd(env, [env.outside], { confirm: async () => ({ approved: false }) });
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "add") return;
    assert.equal(result.outcomes[0]!.status, "denied");
    assert.match(result.outcomes[0]!.reason ?? "", /User denied permission/);
    assert.deepEqual(result.whitelist, []);
    assert.equal(fs.existsSync(getConfigPath(env.workspace)), false);
  });
});

test("add without approval UI is denied", async () => {
  await withEnv(async (env) => {
    const result = await runAdd(env, [env.outside]);
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "add") return;
    assert.equal(result.outcomes[0]!.status, "denied");
    assert.match(result.outcomes[0]!.reason ?? "", /No UI available/);
    assert.equal(fs.existsSync(getConfigPath(env.workspace)), false);
  });
});

test("already writable defaults and whitelist entries are no-ops with no prompt", async () => {
  await withEnv(async (env) => {
    await saveConfig(env.workspace, { version: 1, whitelist: [env.outside] });
    const nested = path.join(env.outside, "nested");
    const projectSub = path.join(env.projectRoot, "src");
    const tempSub = path.join(env.tmpDir, "work");
    let prompts = 0;

    const result = await runAdd(env, [projectSub, tempSub, env.outside, nested], {
      confirm: async () => {
        prompts += 1;
        return { approved: true };
      },
    });

    assert.equal(prompts, 0);
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "add") return;
    assert.equal(result.outcomes.length, 4);
    for (const outcome of result.outcomes) {
      assert.equal(outcome.status, "already_allowed");
      assert.ok(outcome.coveredBy);
    }
    assert.deepEqual(result.whitelist, [env.outside]);
  });
});

test("add accepts an existing file and covers only that path", async () => {
  await withEnv(async (env) => {
    const file = path.join(env.outside, "file.txt");
    const sibling = path.join(env.outside, "sibling.txt");
    fs.writeFileSync(file, "x");
    fs.writeFileSync(sibling, "y");
    const requests: ApprovalRequest[] = [];
    const result = await runAdd(env, [file], {
      confirm: async (request) => {
        requests.push(request);
        return { approved: true };
      },
    });

    assert.equal(requests.length, 1);
    assert.match(requests[0]!.message, new RegExp(file.replace(/\\/g, "\\\\")));
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "add") return;
    assert.equal(result.outcomes[0]!.status, "added");
    assert.deepEqual(result.whitelist, [file]);

    let prompts = 0;
    const again = await runAdd(env, [file], {
      confirm: async () => {
        prompts += 1;
        return { approved: true };
      },
    });
    assert.equal(prompts, 0);
    assert.equal(again.ok, true);
    if (!again.ok || again.action !== "add") return;
    assert.equal(again.outcomes[0]!.status, "already_allowed");
    assert.equal(again.outcomes[0]!.coveredBy, file);

    const siblingResult = await runAdd(env, [sibling], {
      confirm: async () => {
        prompts += 1;
        return { approved: true };
      },
    });
    assert.equal(prompts, 1);
    assert.equal(siblingResult.ok, true);
    if (!siblingResult.ok || siblingResult.action !== "add") return;
    assert.equal(siblingResult.outcomes[0]!.status, "added");
  });
});

test("add rejects the protected config path without prompting", async () => {
  await withEnv(async (env) => {
    const configPath = getConfigPath(env.workspace);
    let prompts = 0;
    const result = await runAdd(env, [configPath], {
      confirm: async () => {
        prompts += 1;
        return { approved: true };
      },
    });

    assert.equal(prompts, 0);
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "add") return;
    assert.equal(result.outcomes[0]!.status, "rejected");
    assert.match(result.outcomes[0]!.reason ?? "", /managed by the edit_permissions tool/);
    assert.equal(fs.existsSync(configPath), false);
  });
});

test("add resolves symlinks and file URLs to real paths", async () => {
  await withEnv(async (env) => {
    const realDir = path.join(env.outside, "real");
    const link = path.join(env.outside, "link");
    const realFile = path.join(env.other, "file.txt");
    fs.mkdirSync(realDir);
    fs.writeFileSync(realFile, "x");
    fs.symlinkSync(realDir, link, process.platform === "win32" ? "junction" : "dir");
    const realDirPath = fs.realpathSync(realDir);
    const realFilePath = fs.realpathSync(realFile);
    const requests: ApprovalRequest[] = [];

    const result = await runAdd(env, [link, pathToFileURL(realFile).href], {
      confirm: async (request) => {
        requests.push(request);
        return { approved: true };
      },
    });

    assert.equal(requests.length, 1);
    assert.match(requests[0]!.message, new RegExp(realDirPath.replace(/\\/g, "\\\\")));
    assert.match(requests[0]!.message, new RegExp(realFilePath.replace(/\\/g, "\\\\")));
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "add") return;
    assert.deepEqual(
      result.outcomes.map((outcome) => [outcome.path, outcome.status]),
      [
        [realDirPath, "added"],
        [realFilePath, "added"],
      ],
    );
    assert.deepEqual(result.whitelist, [realDirPath, realFilePath]);
  });
});

test("add rejects dangling symlinks without prompting", async () => {
  await withEnv(async (env) => {
    const link = path.join(env.outside, "dangling");
    fs.symlinkSync(
      path.join(env.outside, "missing-target"),
      link,
      process.platform === "win32" ? "junction" : "dir",
    );
    let prompts = 0;
    const result = await runAdd(env, [link], {
      confirm: async () => {
        prompts += 1;
        return { approved: true };
      },
    });

    assert.equal(prompts, 0);
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "add") return;
    assert.equal(result.outcomes[0]!.status, "rejected");
    assert.match(result.outcomes[0]!.reason ?? "", /symlink/i);
    assert.deepEqual(result.whitelist, []);
  });
});

test("add allows a nonexistent path when its immediate parent exists", async () => {
  await withEnv(async (env) => {
    const missing = path.join(env.outside, "newfile.txt");
    const requests: ApprovalRequest[] = [];
    const result = await runAdd(env, [missing], {
      confirm: async (request) => {
        requests.push(request);
        return { approved: true };
      },
    });

    assert.equal(requests.length, 1);
    assert.match(requests[0]!.message, /does not exist yet/);
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "add") return;
    assert.equal(result.outcomes[0]!.status, "added");
    assert.deepEqual(result.whitelist, [missing]);
  });
});

test("add rejects a nonexistent path when ancestor directories are missing", async () => {
  await withEnv(async (env) => {
    const deep = path.join(env.outside, "a", "b", "c");
    let prompts = 0;
    const result = await runAdd(env, [deep], {
      confirm: async () => {
        prompts += 1;
        return { approved: true };
      },
    });

    assert.equal(prompts, 0);
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "add") return;
    assert.equal(result.outcomes[0]!.status, "rejected");
    assert.match(result.outcomes[0]!.reason ?? "", /Parent directory does not exist/);
    assert.match(
      result.outcomes[0]!.reason ?? "",
      new RegExp(env.outside.replace(/\\/g, "\\\\")),
    );
    assert.deepEqual(result.whitelist, []);
  });
});

test("mixed add preserves input order and only prompts for candidates", async () => {
  await withEnv(async (env) => {
    const projectSub = path.join(env.projectRoot, "src");
    const deep = path.join(env.outside, "missing", "deep");
    const requests: ApprovalRequest[] = [];

    const result = await runAdd(env, [projectSub, env.outside, deep], {
      confirm: async (request) => {
        requests.push(request);
        return { approved: true };
      },
    });

    assert.equal(requests.length, 1);
    assert.match(requests[0]!.message, new RegExp(env.outside.replace(/\\/g, "\\\\")));
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "add") return;
    assert.deepEqual(
      result.outcomes.map((outcome) => outcome.status),
      ["already_allowed", "added", "rejected"],
    );
    assert.deepEqual(result.whitelist, [env.outside]);
  });
});

test("duplicate input paths produce one outcome", async () => {
  await withEnv(async (env) => {
    const result = await runAdd(env, [env.outside, env.outside], {
      confirm: async () => ({ approved: true }),
    });
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "add") return;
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
    const workspace = createWorkspace({
      projectRoot: env.projectRoot,
      cwd,
      tmpDir: env.tmpDir,
    });

    const result = await runAdd(env, [path.join("..", "..", "..", "shared")], {
      workspace,
      confirm: async (request) => {
        requests.push(request);
        return { approved: true };
      },
    });

    assert.equal(requests.length, 1);
    assert.match(requests[0]!.message, new RegExp(shared.replace(/\\/g, "\\\\")));
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "add") return;
    assert.equal(result.outcomes[0]!.path, shared);
    assert.equal(result.outcomes[0]!.status, "added");

    const loaded = await loadConfig(workspace);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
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
        return { approved: true };
      },
    });
    assert.equal(prompts, 0);
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "add") return;
    assert.equal(result.outcomes[0]!.status, "denied");
    assert.match(result.outcomes[0]!.reason ?? "", /aborted/i);
    assert.deepEqual(result.whitelist, []);
  });
});

test("remove deletes entries without approval and preserves other entries", async () => {
  await withEnv(async (env) => {
    await saveConfig(env.workspace, { version: 1, whitelist: [env.outside, env.other] });
    const result = await runRemove(env, [env.outside]);
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "remove") return;
    assert.equal(result.outcomes.length, 1);
    assert.equal(result.outcomes[0]!.status, "removed");
    assert.deepEqual(result.whitelist, [env.other]);

    const loaded = await loadConfig(env.workspace);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    assert.deepEqual(loaded.config.whitelist, [env.other]);
  });
});

test("removing a path covered by defaults reports that it stays writable", async () => {
  await withEnv(async (env) => {
    const projectSub = path.join(env.projectRoot, "src");
    fs.mkdirSync(projectSub, { recursive: true });
    await saveConfig(env.workspace, { version: 1, whitelist: [projectSub] });
    const result = await runRemove(env, [projectSub]);
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "remove") return;
    assert.equal(result.outcomes[0]!.status, "removed");
    assert.equal(result.outcomes[0]!.stillWritableByDefault, env.projectRoot);
    assert.deepEqual(result.whitelist, []);
  });
});

test("removing an absent entry reports not_found without writing", async () => {
  await withEnv(async (env) => {
    await saveConfig(env.workspace, { version: 1, whitelist: [env.other] });
    const result = await runRemove(env, [env.outside]);
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "remove") return;
    assert.equal(result.outcomes[0]!.status, "not_found");
    assert.deepEqual(result.whitelist, [env.other]);
    const loaded = await loadConfig(env.workspace);
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    assert.deepEqual(loaded.config.whitelist, [env.other]);
  });
});

test("invalid config blocks add and remove without overwriting the file", async () => {
  await withEnv(async (env) => {
    const configPath = getConfigPath(env.workspace);
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, "version = 1\nwhitelist = [", "utf8");

    const addResult = await runAdd(env, [env.outside], { confirm: async () => ({ approved: true }) });
    assert.equal(addResult.ok, false);
    if (addResult.ok) return;
    assert.equal(addResult.issues[0]!.code, "parse_error");
    assert.equal(fs.readFileSync(configPath, "utf8"), "version = 1\nwhitelist = [");

    const removeResult = await runRemove(env, [env.outside]);
    assert.equal(removeResult.ok, false);
    if (removeResult.ok) return;
    assert.equal(removeResult.issues[0]!.code, "parse_error");
    assert.equal(fs.readFileSync(configPath, "utf8"), "version = 1\nwhitelist = [");
  });
});

test("empty path list is a no-op", async () => {
  await withEnv(async (env) => {
    const result = await runAdd(env, [], { confirm: async () => ({ approved: true }) });
    assert.equal(result.ok, true);
    if (!result.ok || result.action !== "add") return;
    assert.deepEqual(result.outcomes, []);
    assert.deepEqual(result.whitelist, []);
    assert.equal(fs.existsSync(getConfigPath(env.workspace)), false);
  });
});
