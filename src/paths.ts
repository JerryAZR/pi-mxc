import os from "node:os";
import path from "node:path";

/** True for a fully qualified absolute path on the current platform (drive or UNC on Windows). */
export function isFullyQualifiedAbsolutePath(value: string): boolean {
  if (process.platform === "win32" || path.sep === "\\") {
    return /^[a-zA-Z]:[\\/]/.test(value) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(value);
  }
  return path.posix.isAbsolute(value);
}

/** Strip trailing separators while preserving the root separator. */
export function stripTrailingSeparators(value: string): string {
  const root = path.parse(value).root;
  let out = value;
  const separators = path.sep === "\\" ? ["\\", "/"] : ["/"];
  while (out.length > root.length && separators.some((separator) => out.endsWith(separator))) {
    out = out.slice(0, -1);
  }
  return out;
}

/** Resolve an absolute or cwd-relative path and normalize it to a canonical absolute spelling. */
export function normalizeAbsolutePath(input: string, cwd: string): string {
  return stripTrailingSeparators(path.resolve(cwd, input));
}

/** Normalize an already-absolute path without resolving it against a cwd. */
export function normalizeStoredAbsolutePath(input: string): string {
  return stripTrailingSeparators(path.normalize(input));
}

/** Comparison key: Windows paths compare case-insensitively. */
export function comparisonKey(value: string): string {
  return path.sep === "\\" ? value.toLowerCase() : value;
}

export function isSamePath(left: string, right: string): boolean {
  return comparisonKey(left) === comparisonKey(right);
}

/** True when `child` is `parent` itself or a descendant of `parent`. */
export function isPathWithin(parent: string, child: string): boolean {
  const parentKey = comparisonKey(parent);
  const childKey = comparisonKey(child);
  if (parentKey === childKey) return true;
  const separator = path.sep;
  const prefix = parentKey.endsWith(separator) ? parentKey : `${parentKey}${separator}`;
  return childKey.startsWith(prefix);
}

export function dedupePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of paths) {
    const key = comparisonKey(value);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(value);
  }
  return unique;
}

/** Hardcoded default writable roots: the project root and the OS temp directory. */
export function getDefaultWritableRoots(projectRoot: string, tmpDir: string = os.tmpdir()): string[] {
  return dedupePaths([
    normalizeAbsolutePath(projectRoot, projectRoot),
    normalizeAbsolutePath(tmpDir, tmpDir),
  ]);
}
