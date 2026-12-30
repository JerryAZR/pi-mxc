import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { getConfigPath, saveConfig } from "../src/config.ts";
import { resolveEffectivePolicy, summarizeConfigIssues } from "../src/effective-policy.ts";
import { createWorkspace } from "../src/workspace.ts";
import { withTempDir } from "./helpers.ts";

test("resolveEffectivePolicy builds a policy from valid config", async () => {
  await withTempDir(async (dir) => {
    const project = path.join(dir, "project");
    const tmp = path.join(dir, "tmp");
    const outside = path.join(dir, "outside");
    await fs.mkdir(project);
    await fs.mkdir(tmp);
    await fs.mkdir(outside);
    const workspace = createWorkspace({ projectRoot: project, tmpDir: tmp });
    const allowed = path.join(outside, "allowed.txt");
    await saveConfig(workspace, { version: 1, whitelist: [allowed] });

    const resolved = await resolveEffectivePolicy(workspace);

    assert.deepEqual(resolved.issues, []);
    assert.equal(resolved.configPath, getConfigPath(workspace));
    assert.deepEqual(resolved.policy.whitelist, [allowed]);
    assert.equal(resolved.policy.checkWritable(allowed).allowed, true);
  });
});

test("resolveEffectivePolicy reports invalid config and uses default writable roots", async () => {
  await withTempDir(async (dir) => {
    const project = path.join(dir, "project");
    const tmp = path.join(dir, "tmp");
    await fs.mkdir(project);
    await fs.mkdir(tmp);
    const workspace = createWorkspace({ projectRoot: project, tmpDir: tmp });
    const configPath = getConfigPath(workspace);
    await fs.writeFile(configPath, "version = 1\nwhitelist = [", "utf8");

    const resolved = await resolveEffectivePolicy(workspace);

    assert.equal(resolved.issues[0]?.code, "parse_error");
    assert.equal(summarizeConfigIssues(resolved.issues), `[parse_error] ${resolved.issues[0]?.message}`);
    assert.deepEqual(resolved.policy.whitelist, []);
    assert.equal(resolved.policy.checkWritable(path.join(project, "file.txt")).allowed, true);
    assert.deepEqual(resolved.policy.checkWritable(path.join(dir, "outside.txt")), {
      allowed: false,
      reason: "outside_writable_roots",
    });
  });
});

test("resolveEffectivePolicy canonicalizes nested and default-covered whitelist entries", async () => {
  await withTempDir(async (dir) => {
    const project = path.join(dir, "project");
    const tmp = path.join(dir, "tmp");
    const outside = path.join(dir, "outside");
    const child = path.join(outside, "child");
    await fs.mkdir(project);
    await fs.mkdir(tmp);
    await fs.mkdir(outside);
    await fs.mkdir(child);
    const workspace = createWorkspace({ projectRoot: project, tmpDir: tmp });
    await saveConfig(workspace, {
      version: 1,
      whitelist: [child, outside, path.join(project, "ignored"), path.join(tmp, "also-ignored")],
    });

    const resolved = await resolveEffectivePolicy(workspace);

    assert.deepEqual(resolved.issues, []);
    assert.deepEqual(resolved.policy.whitelist, [outside]);
    assert.deepEqual(resolved.policy.checkWritable(path.join(child, "file.txt")), {
      allowed: true,
      coveredBy: outside,
    });
    assert.deepEqual(resolved.policy.findCoverage(child), {
      scope: outside,
      kind: "grant",
      relation: "ancestor",
    });
    assert.deepEqual(
      resolved.policy.findDescendantScopes(outside),
      [],
    );
  });
});

test("resolveEffectivePolicy treats missing config as an empty whitelist without issues", async () => {
  await withTempDir(async (dir) => {
    const workspace = createWorkspace({ projectRoot: dir });
    const resolved = await resolveEffectivePolicy(workspace);

    assert.deepEqual(resolved.issues, []);
    assert.deepEqual(resolved.policy.whitelist, []);
  });
});
