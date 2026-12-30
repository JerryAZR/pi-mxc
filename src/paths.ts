import path from "node:path";

export type PathFlavor = "windows" | "posix";

export function currentPathFlavor(platform: NodeJS.Platform = process.platform): PathFlavor {
  return platform === "win32" ? "windows" : "posix";
}

export function pathForFlavor(flavor: PathFlavor): typeof path.win32 {
  return flavor === "windows" ? path.win32 : path.posix;
}

/** True for a fully qualified absolute path on the given platform flavor (drive or UNC on Windows). */
export function isFullyQualifiedAbsolutePath(
  value: string,
  flavor: PathFlavor = currentPathFlavor(),
): boolean {
  if (flavor === "windows") {
    return /^[a-zA-Z]:[\\/]/.test(value) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(value);
  }
  return path.posix.isAbsolute(value);
}

/** Strip trailing separators while preserving the root separator. */
export function stripTrailingSeparators(
  value: string,
  flavor: PathFlavor = currentPathFlavor(),
): string {
  const api = pathForFlavor(flavor);
  const root = api.parse(value).root;
  const separators = flavor === "windows" ? ["\\", "/"] : ["/"];
  let out = value;
  while (out.length > root.length && separators.some((separator) => out.endsWith(separator))) {
    out = out.slice(0, -1);
  }
  return out;
}

/** Resolve an absolute or cwd-relative path and normalize it to a canonical absolute spelling. */
export function normalizeAbsolutePath(
  input: string,
  cwd: string,
  flavor: PathFlavor = currentPathFlavor(),
): string {
  return stripTrailingSeparators(pathForFlavor(flavor).resolve(cwd, input), flavor);
}

/** Normalize an already-absolute path without resolving it against a cwd. */
export function normalizeStoredAbsolutePath(
  input: string,
  flavor: PathFlavor = currentPathFlavor(),
): string {
  return stripTrailingSeparators(pathForFlavor(flavor).normalize(input), flavor);
}

/** Comparison key: Windows paths compare case-insensitively. */
export function comparisonKey(
  value: string,
  flavor: PathFlavor = currentPathFlavor(),
): string {
  return flavor === "windows" ? value.toLowerCase() : value;
}

export function isSamePath(
  left: string,
  right: string,
  flavor: PathFlavor = currentPathFlavor(),
): boolean {
  return comparisonKey(left, flavor) === comparisonKey(right, flavor);
}

/** True when `child` is strictly below `parent` (not equal). */
export function isStrictPathWithin(
  parent: string,
  child: string,
  flavor: PathFlavor = currentPathFlavor(),
): boolean {
  return (
    !isSamePath(parent, child, flavor) &&
    isPathWithin(parent, child, flavor)
  );
}

/** True when `child` is `parent` itself or a descendant of `parent`. */
export function isPathWithin(
  parent: string,
  child: string,
  flavor: PathFlavor = currentPathFlavor(),
): boolean {
  const parentKey = comparisonKey(parent, flavor);
  const childKey = comparisonKey(child, flavor);
  if (parentKey === childKey) return true;
  const separator = flavor === "windows" ? "\\" : "/";
  const prefix = parentKey.endsWith(separator) ? parentKey : `${parentKey}${separator}`;
  return childKey.startsWith(prefix);
}

export function dedupePaths(
  paths: readonly string[],
  flavor: PathFlavor = currentPathFlavor(),
): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of paths) {
    const key = comparisonKey(value, flavor);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(value);
  }
  return unique;
}
