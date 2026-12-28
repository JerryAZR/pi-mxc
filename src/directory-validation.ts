import { promises as fs } from "node:fs";
import path from "node:path";
import { errorMessage } from "./util.ts";

export type DirectoryTargetValidation =
  | { ok: true; missing: boolean }
  | { ok: false; reason: string };

function isNotFoundError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function findNearestExistingAncestor(target: string): Promise<string | undefined> {
  let current = path.dirname(target);
  while (true) {
    try {
      const stat = await fs.stat(current);
      return stat.isDirectory() ? current : `${current} (not a directory)`;
    } catch (error) {
      if (!isNotFoundError(error)) return undefined;
    }
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/**
 * Validate a directory whitelist target. Existing directories and nonexistent
 * directories whose immediate parent exists are accepted; files and paths with
 * missing parent directories are rejected.
 */
export async function validateDirectoryTarget(target: string): Promise<DirectoryTargetValidation> {
  try {
    const stat = await fs.stat(target);
    if (!stat.isDirectory()) {
      return { ok: false, reason: "Whitelist entries must be directories" };
    }
    return { ok: true, missing: false };
  } catch (error) {
    if (!isNotFoundError(error)) {
      return { ok: false, reason: `Cannot inspect path: ${errorMessage(error)}` };
    }
  }

  const parent = path.dirname(target);
  if (parent === target) {
    return { ok: false, reason: "Path is not a directory and has no parent directory" };
  }

  try {
    const stat = await fs.stat(parent);
    if (stat.isDirectory()) {
      return { ok: true, missing: true };
    }
    return { ok: false, reason: `Parent is not a directory: ${parent}` };
  } catch (error) {
    if (!isNotFoundError(error)) {
      return { ok: false, reason: `Cannot inspect parent ${parent}: ${errorMessage(error)}` };
    }
  }

  const ancestor = await findNearestExistingAncestor(target);
  return {
    ok: false,
    reason: ancestor
      ? `Parent directory does not exist: ${parent}. Nearest existing ancestor: ${ancestor}`
      : `Parent directory does not exist: ${parent}`,
  };
}
