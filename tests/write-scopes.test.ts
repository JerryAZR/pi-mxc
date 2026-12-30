import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspace } from "../src/workspace.ts";
import { createWriteScopeSet } from "../src/write-scopes.ts";

function posixWorkspace(projectRoot = "/work/project", tmpDir = "/tmp") {
  return createWorkspace({ projectRoot, tmpDir, flavor: "posix" });
}

test("createWriteScopeSet canonicalizes defaults, duplicates, and nested scopes", () => {
  const workspace = posixWorkspace();
  const set = createWriteScopeSet(workspace, [
    "/ext/repo/src",
    "/ext/repo",
    "/ext/other",
    "/ext/repo",
    "/work/project/inside",
    "/tmp/scratch",
  ]);

  assert.deepEqual(set.defaultRoots, ["/work/project", "/tmp"]);
  assert.deepEqual(set.scopes, ["/ext/repo", "/ext/other"]);
  assert.deepEqual(set.findCoverage("/ext/repo/src/a.ts"), {
    scope: "/ext/repo",
    kind: "grant",
    relation: "ancestor",
  });
  assert.deepEqual(
    createWriteScopeSet(posixWorkspace(), ["/ext/repo", "/ext/repo/src"]).scopes,
    ["/ext/repo"],
  );
});

test("findCoverage reports kind and exact/ancestor relation for defaults and grants", () => {
  const set = createWriteScopeSet(posixWorkspace(), ["/ext/repo", "/data/file.txt"]);

  assert.deepEqual(set.findCoverage("/work/project"), {
    scope: "/work/project",
    kind: "default",
    relation: "exact",
  });
  assert.deepEqual(set.findCoverage("/work/project/src/a.ts"), {
    scope: "/work/project",
    kind: "default",
    relation: "ancestor",
  });
  assert.deepEqual(set.findCoverage("/tmp/scratch"), {
    scope: "/tmp",
    kind: "default",
    relation: "ancestor",
  });
  assert.deepEqual(set.findCoverage("/ext/repo"), {
    scope: "/ext/repo",
    kind: "grant",
    relation: "exact",
  });
  assert.deepEqual(set.findCoverage("/ext/repo/src/a.ts"), {
    scope: "/ext/repo",
    kind: "grant",
    relation: "ancestor",
  });
  assert.equal(set.findCoverage("/ext/repo2"), undefined);
  assert.deepEqual(set.findCoverage("/data/file.txt"), {
    scope: "/data/file.txt",
    kind: "grant",
    relation: "exact",
  });
  assert.equal(set.findCoverage("/unrelated"), undefined);
});

test("findCoverage resolves overlapping default and grant coverage with default priority", () => {
  const workspace = posixWorkspace("/parent/project", "/tmp");
  const set = createWriteScopeSet(workspace, ["/parent"]);

  assert.deepEqual(set.findCoverage("/parent/project/src"), {
    scope: "/parent/project",
    kind: "default",
    relation: "ancestor",
  });
  assert.deepEqual(set.findCoverage("/parent/other"), {
    scope: "/parent",
    kind: "grant",
    relation: "ancestor",
  });
});

test("findDescendantScopes returns strict grant descendants only", () => {
  const set = createWriteScopeSet(posixWorkspace(), [
    "/ext/repo",
    "/ext/other",
    "/data",
  ]);

  assert.deepEqual(set.findDescendantScopes("/ext"), ["/ext/repo", "/ext/other"]);
  assert.deepEqual(set.findDescendantScopes("/ext/repo"), []);
  assert.deepEqual(set.findDescendantScopes("/ext/repo/src"), []);
  assert.deepEqual(set.findDescendantScopes("/ext/repo2"), []);
});

test("addScope adds new scopes and removes strict descendants", () => {
  const set = createWriteScopeSet(posixWorkspace(), ["/ext/repo/src", "/ext/other"]);

  const added = set.addScope("/ext/repo");
  assert.deepEqual(added, {
    status: "added",
    removedScopes: ["/ext/repo/src"],
  });
  assert.deepEqual(set.scopes, ["/ext/other", "/ext/repo"]);

  const repeated = set.addScope("/ext/repo");
  assert.deepEqual(repeated, {
    status: "already_covered",
    coverage: { scope: "/ext/repo", kind: "grant", relation: "exact" },
    removedScopes: [],
  });
  assert.deepEqual(set.scopes, ["/ext/other", "/ext/repo"]);

  const child = set.addScope("/ext/repo/lib");
  assert.deepEqual(child, {
    status: "already_covered",
    coverage: { scope: "/ext/repo", kind: "grant", relation: "ancestor" },
    removedScopes: [],
  });
  assert.deepEqual(set.scopes, ["/ext/other", "/ext/repo"]);
});

test("addScope treats default-root coverage as already covered", () => {
  const set = createWriteScopeSet(posixWorkspace());

  for (const target of ["/work/project/src/a.ts", "/work/project", "/tmp/cache"]) {
    const result = set.addScope(target);
    assert.equal(result.status, "already_covered", target);
    assert.equal(result.coverage?.kind, "default", target);
    assert.deepEqual(result.removedScopes, [], target);
  }
  assert.deepEqual(set.scopes, []);
});

test("removeScope removes exact grants and descendant grants", () => {
  const set = createWriteScopeSet(posixWorkspace(), [
    "/ext/repo",
    "/ext/other",
    "/data/file.txt",
  ]);

  const exact = set.removeScope("/data/file.txt");
  assert.deepEqual(exact, {
    status: "removed",
    removedScopes: ["/data/file.txt"],
    remainingDefaultRoots: [],
  });
  assert.deepEqual(set.scopes, ["/ext/repo", "/ext/other"]);

  const parent = set.removeScope("/ext");
  assert.deepEqual(parent, {
    status: "removed",
    removedScopes: ["/ext/repo", "/ext/other"],
    remainingDefaultRoots: [],
  });
  assert.deepEqual(set.scopes, []);

  assert.deepEqual(set.removeScope("/ext"), {
    status: "already_removed",
    removedScopes: [],
    remainingDefaultRoots: [],
  });
});

test("removeScope removes child grants when only a descendant was granted", () => {
  const set = createWriteScopeSet(posixWorkspace(), ["/ext/repo/src"]);

  const result = set.removeScope("/ext/repo");
  assert.deepEqual(result, {
    status: "removed",
    removedScopes: ["/ext/repo/src"],
    remainingDefaultRoots: [],
  });
  assert.deepEqual(set.scopes, []);
});

test("removeScope refuses when a strict ancestor grant covers the target", () => {
  const set = createWriteScopeSet(posixWorkspace(), ["/ext/repo"]);
  const result = set.removeScope("/ext/repo/src");

  assert.deepEqual(result, {
    status: "covered_by_ancestor",
    coverage: { scope: "/ext/repo", kind: "grant", relation: "ancestor" },
    removedScopes: [],
    remainingDefaultRoots: [],
  });
  assert.deepEqual(set.scopes, ["/ext/repo"]);
});

test("removeScope refuses when a default root covers the target", () => {
  const set = createWriteScopeSet(posixWorkspace());

  assert.deepEqual(set.removeScope("/work/project/src/a.ts"), {
    status: "covered_by_default",
    coverage: { scope: "/work/project", kind: "default", relation: "ancestor" },
    removedScopes: [],
    remainingDefaultRoots: [],
  });
  assert.deepEqual(set.removeScope("/work/project"), {
    status: "covered_by_default",
    coverage: { scope: "/work/project", kind: "default", relation: "exact" },
    removedScopes: [],
    remainingDefaultRoots: [],
  });
});

test("removeScope reports residual default roots on refusal statuses", () => {
  const ancestorWorkspace = posixWorkspace("/work/team/repo", "/tmp");
  const ancestorSet = createWriteScopeSet(ancestorWorkspace, ["/work"]);
  assert.deepEqual(ancestorSet.removeScope("/work/team"), {
    status: "covered_by_ancestor",
    coverage: { scope: "/work", kind: "grant", relation: "ancestor" },
    removedScopes: [],
    remainingDefaultRoots: ["/work/team/repo"],
  });

  const nestedDefaults = createWriteScopeSet(
    posixWorkspace("/work/team", "/work/team/tmp"),
  );
  assert.deepEqual(nestedDefaults.removeScope("/work/team"), {
    status: "covered_by_default",
    coverage: { scope: "/work/team", kind: "default", relation: "exact" },
    removedScopes: [],
    remainingDefaultRoots: ["/work/team/tmp"],
  });
});

test("clone creates an independent scope set", () => {
  const original = createWriteScopeSet(posixWorkspace(), ["/ext/repo"]);
  const clone = original.clone();
  clone.addScope("/ext/other");
  clone.removeScope("/ext/repo");

  assert.deepEqual(original.scopes, ["/ext/repo"]);
  assert.deepEqual(clone.scopes, ["/ext/other"]);
});

test("removeScope reports default roots strictly below a removed ancestor grant", () => {
  const workspace = posixWorkspace("/parent/project", "/tmp");
  const set = createWriteScopeSet(workspace, ["/parent"]);

  const result = set.removeScope("/parent");
  assert.deepEqual(result, {
    status: "removed",
    removedScopes: ["/parent"],
    remainingDefaultRoots: ["/parent/project"],
  });
  assert.deepEqual(set.scopes, []);

  const noGrant = set.removeScope("/parent");
  assert.deepEqual(noGrant, {
    status: "already_removed",
    removedScopes: [],
    remainingDefaultRoots: ["/parent/project"],
  });
});

test("scope comparisons follow Windows case-insensitivity and separators", () => {
  const workspace = createWorkspace({
    projectRoot: "C:\\Work\\Proj",
    tmpDir: "C:\\Temp",
    flavor: "windows",
  });
  const set = createWriteScopeSet(workspace, [
    "D:\\Shared\\Sub",
    "D:/Shared",
    "d:\\shared\\sub",
  ]);

  assert.deepEqual(set.scopes, ["D:\\Shared"]);
  assert.deepEqual(set.findCoverage("d:\\shared\\file.txt"), {
    scope: "D:\\Shared",
    kind: "grant",
    relation: "ancestor",
  });
  assert.deepEqual(set.findCoverage("c:\\work\\proj\\src"), {
    scope: "C:\\Work\\Proj",
    kind: "default",
    relation: "ancestor",
  });
  assert.deepEqual(set.removeScope("D:\\SHARED\\Sub"), {
    status: "covered_by_ancestor",
    coverage: { scope: "D:\\Shared", kind: "grant", relation: "ancestor" },
    removedScopes: [],
    remainingDefaultRoots: [],
  });
});
