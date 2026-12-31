import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import type { ApprovalDecision, ApprovalRequest } from "../src/approval.ts";
import { getConfigPath, loadConfig, saveConfig } from "../src/config.ts";
import { resolveEffectivePolicy } from "../src/effective-policy.ts";
import {
  requestWriteScopes,
  revokeWriteScopes,
  type RequestWriteAccessResult,
  type RevokeWriteAccessResult,
} from "../src/permissions.ts";
import { createWorkspace, type Workspace } from "../src/workspace.ts";
import { canonicalPathSync, makeTempDir } from "./helpers.ts";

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
  const base = canonicalPathSync(makeTempDir("pi-mxc-perm-"));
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

async function configWhitelist(env: TestEnv): Promise<string[]> {
  const loaded = await loadConfig(env.workspace);
  assert.equal(loaded.ok, true);
  if (!loaded.ok) throw new Error("config load failed");
  return loaded.config.whitelist;
}

function runRequest(
  env: TestEnv,
  paths: string[],
  options: {
    reason?: string;
    workspace?: Workspace;
    confirm?: (request: ApprovalRequest) => Promise<ApprovalDecision>;
    signal?: AbortSignal;
  } = {},
): Promise<RequestWriteAccessResult> {
  return requestWriteScopes({
    workspace: options.workspace ?? env.workspace,
    paths,
    ...(options.reason !== undefined ? { reason: options.reason } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    ...(options.confirm !== undefined ? { confirmApproval: options.confirm } : {}),
  });
}

function runRevoke(
  env: TestEnv,
  paths: string[],
  options: { workspace?: Workspace } = {},
): Promise<RevokeWriteAccessResult> {
  return revokeWriteScopes({
    workspace: options.workspace ?? env.workspace,
    paths,
  });
}

test("request prompts once, persists the canonical scope, and reports granted", async () => {
  await withEnv(async (env) => {
    const requests: ApprovalRequest[] = [];
    const result = await runRequest(env, [env.outside], {
      reason: "shared build output",
      confirm: async (request) => {
        requests.push(request);
        return { approved: true };
      },
    });

    assert.equal(requests.length, 1);
    assert.match(requests[0]!.title, /Grant write access/);
    assert.match(requests[0]!.message, new RegExp(env.outside.replace(/\\/g, "\\\\")));
    assert.match(requests[0]!.message, /shared build output/);
    assert.match(requests[0]!.message, /Granted paths include all descendants/);

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.outcomes, [
      { path: env.outside, status: "granted" },
    ]);
    assert.deepEqual(await configWhitelist(env), [env.outside]);
  });
});

test("approval note is preserved on granted and denied results", async () => {
  await withEnv(async (env) => {
    const granted = await runRequest(env, [env.outside], {
      confirm: async () => ({ approved: true, note: "only for this build" }),
    });
    assert.equal(granted.ok, true);
    if (!granted.ok) return;
    assert.equal(granted.approvalNote, "only for this build");
    assert.equal(granted.outcomes[0]!.status, "granted");

    const denied = await runRequest(env, [env.other], {
      confirm: async () => ({ approved: false, note: "use the temp dir instead" }),
    });
    assert.equal(denied.ok, true);
    if (!denied.ok) return;
    assert.equal(denied.approvalNote, "use the temp dir instead");
    assert.equal(denied.outcomes[0]!.status, "denied");
    assert.deepEqual(await configWhitelist(env), [env.outside]);
  });
});

test("request denied by user does not write config", async () => {
  await withEnv(async (env) => {
    const result = await runRequest(env, [env.outside], {
      confirm: async () => ({ approved: false }),
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.outcomes[0]!.status, "denied");
    assert.equal(fs.existsSync(getConfigPath(env.workspace)), false);
  });
});

test("request without approval UI is denied without prompting", async () => {
  await withEnv(async (env) => {
    const result = await runRequest(env, [env.outside]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.outcomes[0]!.status, "denied");
    assert.match(result.outcomes[0]!.reason ?? "", /No UI available/);
  });
});

test("request aborted before approval does not prompt", async () => {
  await withEnv(async (env) => {
    const controller = new AbortController();
    controller.abort();
    let prompts = 0;
    const result = await runRequest(env, [env.outside], {
      signal: controller.signal,
      confirm: async () => {
        prompts += 1;
        return { approved: true };
      },
    });
    assert.equal(prompts, 0);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.outcomes[0]!.status, "denied");
    assert.match(result.outcomes[0]!.reason ?? "", /aborted/);
  });
});

test("already writable defaults and grants are no-ops without prompting", async () => {
  await withEnv(async (env) => {
    await saveConfig(env.workspace, { version: 1, whitelist: [env.outside] });
    let prompts = 0;
    const projectSub = path.join(env.projectRoot, "src");
    const result = await runRequest(
      env,
      [projectSub, path.join(env.tmpDir, "scratch"), env.outside],
      {
        confirm: async () => {
          prompts += 1;
          return { approved: true };
        },
      },
    );
    assert.equal(prompts, 0);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.outcomes, [
      {
        path: projectSub,
        status: "already_writable",
        coveredBy: env.workspace.projectRoot,
      },
      {
        path: path.join(env.tmpDir, "scratch"),
        status: "already_writable",
        coveredBy: env.workspace.tmpDir,
      },
      {
        path: env.outside,
        status: "already_writable",
        coveredBy: env.outside,
      },
    ]);
    assert.deepEqual(await configWhitelist(env), [env.outside]);
  });
});

test("request rejects the protected config path without prompting", async () => {
  await withEnv(async (env) => {
    let prompts = 0;
    const result = await runRequest(env, [getConfigPath(env.workspace)], {
      confirm: async () => {
        prompts += 1;
        return { approved: true };
      },
    });
    assert.equal(prompts, 0);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.outcomes[0]!.status, "rejected");
    assert.match(result.outcomes[0]!.reason ?? "", /config file is managed/);
    assert.equal(fs.existsSync(getConfigPath(env.workspace)), false);
  });
});

test("request accepts existing files, directories, missing targets with existing parent, and file URLs", async () => {
  await withEnv(async (env) => {
    const file = path.join(env.outside, "file.txt");
    fs.writeFileSync(file, "x");
    const missing = path.join(env.outside, "new.txt");
    const requests: ApprovalRequest[] = [];
    const result = await runRequest(
      env,
      [file, env.other, missing, pathToFileURL(file).href],
      {
        confirm: async (request) => {
          requests.push(request);
          return { approved: true };
        },
      },
    );
    assert.equal(requests.length, 1);
    assert.match(requests[0]!.message, /does not exist yet/);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(
      result.outcomes.map((outcome) => [outcome.path, outcome.status]),
      [
        [file, "granted"],
        [env.other, "granted"],
        [missing, "granted"],
      ],
    );
    assert.deepEqual(await configWhitelist(env), [file, env.other, missing]);
  });
});

test("request rejects invalid, missing-parent, and dangling paths without prompting", async () => {
  await withEnv(async (env) => {
    const deep = path.join(env.outside, "a", "b");
    const dangling = path.join(env.outside, "dangling");
    fs.symlinkSync(
      path.join(env.outside, "missing-target"),
      dangling,
      process.platform === "win32" ? "junction" : "dir",
    );
    let prompts = 0;
    const result = await runRequest(env, ["", deep, dangling], {
      confirm: async () => {
        prompts += 1;
        return { approved: true };
      },
    });
    assert.equal(prompts, 0);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.outcomes[0]!.status, "rejected");
    assert.equal(result.outcomes[1]!.status, "rejected");
    assert.match(result.outcomes[1]!.reason ?? "", /Parent directory does not exist/);
    assert.equal(result.outcomes[2]!.status, "rejected");
    assert.match(result.outcomes[2]!.reason ?? "", /symlink/i);
    assert.equal(fs.existsSync(getConfigPath(env.workspace)), false);
  });
});

test("request resolves symlinks to real paths", async () => {
  await withEnv(async (env) => {
    const realDir = path.join(env.outside, "real");
    const link = path.join(env.outside, "link");
    const realFile = path.join(env.other, "file.txt");
    fs.mkdirSync(realDir);
    fs.writeFileSync(realFile, "x");
    fs.symlinkSync(realDir, link, process.platform === "win32" ? "junction" : "dir");
    const realDirPath = canonicalPathSync(realDir);
    const realFilePath = canonicalPathSync(realFile);
    const requests: ApprovalRequest[] = [];
    const result = await runRequest(env, [link, pathToFileURL(realFile).href], {
      confirm: async (request) => {
        requests.push(request);
        return { approved: true };
      },
    });
    assert.equal(requests.length, 1);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(
      result.outcomes.map((outcome) => [outcome.path, outcome.status]),
      [
        [realDirPath, "granted"],
        [realFilePath, "granted"],
      ],
    );
    assert.deepEqual(await configWhitelist(env), [realDirPath, realFilePath]);
  });
});

test("mixed request preserves input order and only prompts for candidates", async () => {
  await withEnv(async (env) => {
    const projectSub = path.join(env.projectRoot, "src");
    const deep = path.join(env.outside, "missing", "deep");
    const requests: ApprovalRequest[] = [];
    const result = await runRequest(env, [projectSub, env.outside, deep], {
      confirm: async (request) => {
        requests.push(request);
        return { approved: true };
      },
    });
    assert.equal(requests.length, 1);
    assert.match(requests[0]!.message, new RegExp(env.outside.replace(/\\/g, "\\\\")));
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(
      result.outcomes.map((outcome) => [outcome.path, outcome.status]),
      [
        [projectSub, "already_writable"],
        [env.outside, "granted"],
        [deep, "rejected"],
      ],
    );
  });
});

test("duplicate input paths produce one outcome", async () => {
  await withEnv(async (env) => {
    const file = path.join(env.outside, "file.txt");
    fs.writeFileSync(file, "x");
    const result = await runRequest(env, [file, file], {
      confirm: async () => ({ approved: true }),
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.outcomes, [{ path: file, status: "granted" }]);
  });
});

test("relative request paths resolve against cwd and are stored absolute", async () => {
  await withEnv(async (env) => {
    const result = await runRequest(env, ["../outside"], {
      confirm: async () => ({ approved: true }),
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.outcomes[0]!.path, env.outside);
    assert.deepEqual(await configWhitelist(env), [env.outside]);
  });
});

test("granting a parent replaces existing descendant grants", async () => {
  await withEnv(async (env) => {
    const child = path.join(env.outside, "child");
    fs.mkdirSync(child);
    await saveConfig(env.workspace, { version: 1, whitelist: [child] });
    const requests: ApprovalRequest[] = [];
    const result = await runRequest(env, [env.outside], {
      confirm: async (request) => {
        requests.push(request);
        return { approved: true };
      },
    });
    assert.equal(requests.length, 1);
    assert.match(requests[0]!.message, new RegExp(`supersedes existing:.*${child.replace(/\\/g, "\\\\")}`));
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.outcomes, [
      {
        path: env.outside,
        status: "granted",
        supersededScopes: [child],
      },
    ]);
    assert.deepEqual(await configWhitelist(env), [env.outside]);

    const resolved = await resolveEffectivePolicy(env.workspace);
    assert.deepEqual(resolved.policy.checkWritable(path.join(child, "file.txt")), {
      allowed: true,
      coveredBy: env.outside,
    });
  });
});

test("approved broader grant updates coveredBy of already-writable requested descendants", async () => {
  await withEnv(async (env) => {
    const child = path.join(env.outside, "child");
    fs.mkdirSync(child);
    await saveConfig(env.workspace, { version: 1, whitelist: [child] });

    const result = await runRequest(env, [child, env.outside], {
      confirm: async () => ({ approved: true }),
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.outcomes, [
      {
        path: child,
        status: "already_writable",
        coveredBy: env.outside,
      },
      {
        path: env.outside,
        status: "granted",
        supersededScopes: [child],
      },
    ]);
    assert.deepEqual(await configWhitelist(env), [env.outside]);
  });
});

test("empty request and revoke path lists are no-ops", async () => {
  await withEnv(async (env) => {
    const requested = await runRequest(env, []);
    assert.deepEqual(requested, { ok: true, outcomes: [] });
    const revoked = await runRevoke(env, []);
    assert.deepEqual(revoked, { ok: true, outcomes: [] });
    assert.equal(fs.existsSync(getConfigPath(env.workspace)), false);
  });
});

test("requesting a child under an existing parent grant is a no-op", async () => {
  await withEnv(async (env) => {
    const child = path.join(env.outside, "child");
    fs.mkdirSync(child);
    await saveConfig(env.workspace, { version: 1, whitelist: [env.outside] });
    let prompts = 0;
    const result = await runRequest(env, [child], {
      confirm: async () => {
        prompts += 1;
        return { approved: true };
      },
    });
    assert.equal(prompts, 0);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.outcomes, [
      {
        path: child,
        status: "already_writable",
        coveredBy: env.outside,
      },
    ]);
    assert.deepEqual(await configWhitelist(env), [env.outside]);
  });
});

test("requested children are shadowed by a requested parent before approval", async () => {
  await withEnv(async (env) => {
    const child = path.join(env.outside, "child");
    fs.mkdirSync(child);
    const requests: ApprovalRequest[] = [];
    const result = await runRequest(env, [child, env.outside], {
      confirm: async (request) => {
        requests.push(request);
        return { approved: true };
      },
    });
    assert.equal(requests.length, 1);
    assert.match(requests[0]!.message, /also covers requested:.*child/);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.outcomes, [
      { path: child, status: "granted", coveredBy: env.outside },
      { path: env.outside, status: "granted" },
    ]);
    assert.deepEqual(await configWhitelist(env), [env.outside]);
  });
});

test("request handling a legacy nested config canonicalizes it when writing", async () => {
  await withEnv(async (env) => {
    const child = path.join(env.outside, "child");
    fs.mkdirSync(child);
    await saveConfig(env.workspace, { version: 1, whitelist: [child, env.outside] });
    const result = await runRequest(env, [env.other], {
      confirm: async () => ({ approved: true }),
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.outcomes[0]!.status, "granted");
    assert.deepEqual(await configWhitelist(env), [env.outside, env.other]);
  });
});

test("invalid config blocks request and does not overwrite the file", async () => {
  await withEnv(async (env) => {
    const configPath = getConfigPath(env.workspace);
    fs.writeFileSync(configPath, "version = 1\nwhitelist = [", "utf8");
    let prompts = 0;
    const result = await runRequest(env, [env.outside], {
      confirm: async () => {
        prompts += 1;
        return { approved: true };
      },
    });
    assert.equal(prompts, 0);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.issues[0]!.code, "parse_error");
    assert.equal(fs.readFileSync(configPath, "utf8"), "version = 1\nwhitelist = [");
  });
});

test("revoke removes an exact grant without approval and preserves unrelated grants", async () => {
  await withEnv(async (env) => {
    await saveConfig(env.workspace, {
      version: 1,
      whitelist: [env.outside, env.other],
    });
    const result = await runRevoke(env, [env.outside]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.outcomes, [
      {
        path: env.outside,
        status: "revoked",
        removedScopes: [env.outside],
      },
    ]);
    assert.deepEqual(await configWhitelist(env), [env.other]);
  });
});

test("revoke removes descendant grants when revoking their ancestor", async () => {
  await withEnv(async (env) => {
    const child = path.join(env.outside, "child");
    fs.mkdirSync(child);
    await saveConfig(env.workspace, {
      version: 1,
      whitelist: [child, env.other],
    });
    const result = await runRevoke(env, [env.outside]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.outcomes, [
      {
        path: env.outside,
        status: "revoked",
        removedScopes: [child],
      },
    ]);
    assert.deepEqual(await configWhitelist(env), [env.other]);
  });
});

test("revoke refuses a child covered by a broader grant", async () => {
  await withEnv(async (env) => {
    const child = path.join(env.outside, "child");
    fs.mkdirSync(child);
    await saveConfig(env.workspace, { version: 1, whitelist: [env.outside] });
    const result = await runRevoke(env, [child]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.outcomes, [
      {
        path: child,
        status: "covered_by_ancestor",
        coveredBy: env.outside,
      },
    ]);
    assert.deepEqual(await configWhitelist(env), [env.outside]);
  });
});

test("revoke reports default writable roots as permanently writable", async () => {
  await withEnv(async (env) => {
    const result = await runRevoke(env, [env.projectRoot, path.join(env.projectRoot, "src")]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.outcomes, [
      {
        path: env.projectRoot,
        status: "permanently_writable",
        coveredBy: env.workspace.projectRoot,
      },
      {
        path: path.join(env.projectRoot, "src"),
        status: "permanently_writable",
        coveredBy: env.workspace.projectRoot,
      },
    ]);
  });
});

test("revoke reports default roots strictly below a removed grant as partially revoked", async () => {
  await withEnv(async (env) => {
    await saveConfig(env.workspace, { version: 1, whitelist: [env.base] });
    const result = await runRevoke(env, [env.base]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.outcomes, [
      {
        path: env.base,
        status: "partially_revoked",
        removedScopes: [env.base],
        remainingWritableRoots: [env.workspace.projectRoot, env.workspace.tmpDir],
      },
    ]);
    assert.deepEqual(await configWhitelist(env), []);

    const repeated = await runRevoke(env, [env.base]);
    assert.equal(repeated.ok, true);
    if (!repeated.ok) return;
    assert.deepEqual(repeated.outcomes, [
      {
        path: env.base,
        status: "partially_revoked",
        remainingWritableRoots: [env.workspace.projectRoot, env.workspace.tmpDir],
      },
    ]);
  });
});

test("revoke propagates residual default roots on refusal outcomes", async () => {
  await withEnv(async (env) => {
    const team = path.join(env.outside, "team");
    const projectRoot = path.join(team, "repo");
    const tmpDir = path.join(env.other, "tmp");
    fs.mkdirSync(projectRoot, { recursive: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    const workspace = createWorkspace({ projectRoot, tmpDir, cwd: projectRoot });
    await saveConfig(workspace, { version: 1, whitelist: [env.outside] });

    const ancestor = await runRevoke(env, [team], { workspace });
    assert.equal(ancestor.ok, true);
    if (!ancestor.ok) return;
    assert.deepEqual(ancestor.outcomes, [
      {
        path: team,
        status: "covered_by_ancestor",
        coveredBy: env.outside,
        remainingWritableRoots: [projectRoot],
      },
    ]);

    const nestedProject = path.join(env.other, "nested-team");
    const nestedTmp = path.join(nestedProject, "tmp");
    fs.mkdirSync(nestedTmp, { recursive: true });
    const nestedWorkspace = createWorkspace({
      projectRoot: nestedProject,
      tmpDir: nestedTmp,
      cwd: nestedProject,
    });
    const nested = await runRevoke(env, [nestedProject], {
      workspace: nestedWorkspace,
    });
    assert.equal(nested.ok, true);
    if (!nested.ok) return;
    assert.deepEqual(nested.outcomes, [
      {
        path: nestedProject,
        status: "permanently_writable",
        coveredBy: nestedProject,
        remainingWritableRoots: [nestedTmp],
      },
    ]);
  });
});

test("revoke is idempotent and reports already_revoked when nothing was writable", async () => {
  await withEnv(async (env) => {
    await saveConfig(env.workspace, { version: 1, whitelist: [env.outside] });
    assert.equal((await runRevoke(env, [env.outside])).ok, true);
    const repeated = await runRevoke(env, [env.outside]);
    assert.equal(repeated.ok, true);
    if (!repeated.ok) return;
    assert.deepEqual(repeated.outcomes, [
      { path: env.outside, status: "already_revoked" },
    ]);
  });
});

test("revoke handles legacy nested grants canonically", async () => {
  await withEnv(async (env) => {
    const child = path.join(env.outside, "child");
    fs.mkdirSync(child);
    await saveConfig(env.workspace, {
      version: 1,
      whitelist: [child, env.outside],
    });

    const childAttempt = await runRevoke(env, [child]);
    assert.equal(childAttempt.ok, true);
    if (!childAttempt.ok) return;
    assert.deepEqual(childAttempt.outcomes, [
      {
        path: child,
        status: "covered_by_ancestor",
        coveredBy: env.outside,
      },
    ]);

    const parent = await runRevoke(env, [env.outside]);
    assert.equal(parent.ok, true);
    if (!parent.ok) return;
    assert.deepEqual(parent.outcomes, [
      {
        path: env.outside,
        status: "revoked",
        removedScopes: [env.outside],
      },
    ]);
    assert.deepEqual(await configWhitelist(env), []);
  });
});

test("revoke rejects the config path without mutating config", async () => {
  await withEnv(async (env) => {
    await saveConfig(env.workspace, { version: 1, whitelist: [env.outside] });
    const result = await runRevoke(env, [getConfigPath(env.workspace)]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.outcomes[0]!.status, "already_revoked");
    assert.deepEqual(await configWhitelist(env), [env.outside]);
  });
});

test("revoke batch outcomes are deterministic and order-independent", async () => {
  const orders = [
    ["outside", "outsideChild"],
    ["outsideChild", "outside"],
  ] as const;

  for (const order of orders) {
    await withEnv(async (env) => {
      const child = path.join(env.outside, "child");
      fs.mkdirSync(child);
      await saveConfig(env.workspace, { version: 1, whitelist: [child] });
      const paths = order.map((key) => (key === "outside" ? env.outside : child));
      const result = await runRevoke(env, paths);
      assert.equal(result.ok, true);
      if (!result.ok) return;
      const byPath = new Map(result.outcomes.map((outcome) => [outcome.path, outcome]));
      assert.deepEqual(byPath.get(env.outside), {
        path: env.outside,
        status: "revoked",
        removedScopes: [child],
      });
      assert.deepEqual(byPath.get(child), {
        path: child,
        status: "already_revoked",
      });
      assert.deepEqual(result.outcomes.map((outcome) => outcome.path), paths);
      assert.deepEqual(await configWhitelist(env), []);
    });
  }
});

test("revoke handles mixed outcomes and invalid paths", async () => {
  await withEnv(async (env) => {
    const child = path.join(env.outside, "child");
    const unrelated = path.join(env.base, "unrelated");
    fs.mkdirSync(child);
    fs.mkdirSync(unrelated);
    await saveConfig(env.workspace, {
      version: 1,
      whitelist: [env.outside, env.other],
    });

    const result = await runRevoke(env, [
      env.other,
      child,
      "",
      unrelated,
    ]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(
      result.outcomes.map((outcome) => [outcome.path, outcome.status]),
      [
        [env.other, "revoked"],
        [child, "covered_by_ancestor"],
        ["", "rejected"],
        [unrelated, "already_revoked"],
      ],
    );
    assert.deepEqual(await configWhitelist(env), [env.outside]);
  });
});

test("invalid config blocks revoke and does not overwrite the file", async () => {
  await withEnv(async (env) => {
    const configPath = getConfigPath(env.workspace);
    fs.writeFileSync(configPath, "version = 1\nwhitelist = [", "utf8");
    const result = await runRevoke(env, [env.outside]);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.issues[0]!.code, "parse_error");
    assert.equal(fs.readFileSync(configPath, "utf8"), "version = 1\nwhitelist = [");
  });
});

test("symlink config blocks request and revoke without modifying its target", async () => {
  await withEnv(async (env) => {
    const configPath = getConfigPath(env.workspace);
    const target = path.join(env.base, "config-target.toml");
    fs.writeFileSync(target, "version = 2\n", "utf8");
    try {
      fs.symlinkSync(target, configPath);
    } catch {
      return;
    }

    let prompts = 0;
    const requested = await runRequest(env, [env.outside], {
      confirm: async () => {
        prompts += 1;
        return { approved: true };
      },
    });
    assert.equal(prompts, 0);
    assert.equal(requested.ok, false);
    if (requested.ok) return;
    assert.equal(requested.issues[0]?.code, "symlink");
    assert.equal(fs.readFileSync(target, "utf8"), "version = 2\n");

    const revoked = await runRevoke(env, [env.outside]);
    assert.equal(revoked.ok, false);
    if (revoked.ok) return;
    assert.equal(revoked.issues[0]?.code, "symlink");
    assert.equal(fs.readFileSync(target, "utf8"), "version = 2\n");
  });
});
