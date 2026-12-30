import assert from "node:assert/strict";
import test from "node:test";
import {
  comparisonKey,
  currentPathFlavor,
  dedupePaths,
  isFullyQualifiedAbsolutePath,
  isPathWithin,
  isStrictPathWithin,
  isSamePath,
  normalizeAbsolutePath,
  normalizeStoredAbsolutePath,
} from "../src/paths.ts";

test("currentPathFlavor maps platform names", () => {
  assert.equal(currentPathFlavor("win32"), "windows");
  assert.equal(currentPathFlavor("linux"), "posix");
  assert.equal(currentPathFlavor("darwin"), "posix");
});

test("isFullyQualifiedAbsolutePath checks fully qualified absolute paths", () => {
  assert.equal(isFullyQualifiedAbsolutePath("C:\\work", "windows"), true);
  assert.equal(isFullyQualifiedAbsolutePath("D:/work", "windows"), true);
  assert.equal(isFullyQualifiedAbsolutePath("\\\\server\\share\\dir", "windows"), true);
  assert.equal(isFullyQualifiedAbsolutePath("C:work", "windows"), false);
  assert.equal(isFullyQualifiedAbsolutePath("\\work", "windows"), false);
  assert.equal(isFullyQualifiedAbsolutePath("work", "windows"), false);

  assert.equal(isFullyQualifiedAbsolutePath("/work", "posix"), true);
  assert.equal(isFullyQualifiedAbsolutePath("work", "posix"), false);
  assert.equal(isFullyQualifiedAbsolutePath("../work", "posix"), false);
});

test("normalizeAbsolutePath resolves against cwd and strips trailing separators", () => {
  assert.equal(normalizeAbsolutePath("sub\\dir\\", "C:\\work", "windows"), "C:\\work\\sub\\dir");
  assert.equal(normalizeAbsolutePath("C:/Work/", "D:\\other", "windows"), "C:\\Work");
  assert.equal(normalizeStoredAbsolutePath("C:/Work/", "windows"), "C:\\Work");
  assert.equal(normalizeStoredAbsolutePath("C:\\", "windows"), "C:\\");

  assert.equal(normalizeAbsolutePath("../x/", "/a/b", "posix"), "/a/x");
  assert.equal(normalizeStoredAbsolutePath("/a/b/", "posix"), "/a/b");
  assert.equal(normalizeStoredAbsolutePath("/", "posix"), "/");
});

test("Windows paths compare case-insensitively; posix paths are case-sensitive", () => {
  assert.equal(comparisonKey("C:\\Work\\Dir", "windows"), "c:\\work\\dir");
  assert.equal(isSamePath("C:\\Work", "c:\\work", "windows"), true);
  assert.equal(isSamePath("/Work", "/work", "posix"), false);
  assert.equal(isSamePath("/work", "/work", "posix"), true);
});

test("isPathWithin respects path boundaries and roots", () => {
  assert.equal(isPathWithin("C:\\", "C:\\foo", "windows"), true);
  assert.equal(isPathWithin("C:\\Work", "C:\\work\\sub", "windows"), true);
  assert.equal(isPathWithin("C:\\Work", "C:\\Work", "windows"), true);
  assert.equal(isPathWithin("C:\\Work", "C:\\Workshop", "windows"), false);
  assert.equal(isPathWithin("C:\\Work", "D:\\Work\\sub", "windows"), false);

  assert.equal(isPathWithin("/", "/foo", "posix"), true);
  assert.equal(isPathWithin("/work", "/work/sub", "posix"), true);
  assert.equal(isPathWithin("/work", "/workshop", "posix"), false);
  assert.equal(isPathWithin("/Work", "/work/sub", "posix"), false);
});

test("isStrictPathWithin excludes the path itself and handles flavor boundaries", () => {
  assert.equal(isStrictPathWithin("C:\\Work", "C:\\work\\sub", "windows"), true);
  assert.equal(isStrictPathWithin("C:\\Work", "c:\\work", "windows"), false);
  assert.equal(isStrictPathWithin("C:\\Work", "C:\\Workshop", "windows"), false);
  assert.equal(isStrictPathWithin("/work", "/work/sub", "posix"), true);
  assert.equal(isStrictPathWithin("/work", "/work", "posix"), false);
});

test("dedupePaths keeps first spelling and dedupes by flavor comparison", () => {
  assert.deepEqual(
    dedupePaths(["C:\\Work\\a", "c:\\work\\A", "C:\\Work\\b"], "windows"),
    ["C:\\Work\\a", "C:\\Work\\b"],
  );
  assert.deepEqual(dedupePaths(["/work/a", "/Work/A"], "posix"), ["/work/a", "/Work/A"]);
});
