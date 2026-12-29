import { promises as fs } from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import {
  currentPathFlavor,
  normalizeAbsolutePath,
  normalizeStoredAbsolutePath,
  pathForFlavor,
  type PathFlavor,
} from "./paths.ts";
import { errorMessage } from "./util.ts";

export interface ResolveAgentPathOptions {
  flavor?: PathFlavor;
  homeDir?: string;
  tmpDir?: string;
}

function isNotFoundError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

export function isWindowsTempShellPath(input: string): boolean {
  return input === "/tmp" || input.startsWith("/tmp/");
}

/** Match pi's file-tool handling of Git Bash/MSYS/Cygwin drive paths and `/tmp`. */
function normalizeWindowsShellPath(
  filePath: string,
  tmpDir: string,
  pathApi: ReturnType<typeof pathForFlavor>,
): string {
  if (filePath === "/tmp") return tmpDir;
  if (filePath.startsWith("/tmp/")) return pathApi.join(tmpDir, filePath.slice("/tmp/".length));
  if (!filePath.startsWith("/") || filePath.startsWith("//") || filePath.includes("\\")) {
    return filePath;
  }
  const match = filePath.match(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i);
  if (!match) return filePath;
  const suffix = match[2]?.replaceAll("/", "\\");
  return `${match[1]!.toUpperCase()}:\\${suffix ?? ""}`;
}

/**
 * Normalize an agent-provided path lexically the way pi's write/edit tools do
 * before touching the filesystem (shell drive paths, tilde, file URL, cwd).
 */
export function normalizeAgentPath(
  input: string,
  cwd: string,
  options: ResolveAgentPathOptions = {},
): string {
  const flavor = options.flavor ?? currentPathFlavor();
  const pathApi = pathForFlavor(flavor);
  let normalized = input;

  if (flavor === "windows") {
    normalized = normalizeWindowsShellPath(normalized, options.tmpDir ?? os.tmpdir(), pathApi);
  }

  const homeDir = options.homeDir ?? os.homedir();
  if (normalized === "~") {
    normalized = homeDir;
  } else if (
    normalized.startsWith("~/") ||
    (flavor === "windows" && normalized.startsWith("~\\"))
  ) {
    normalized = pathApi.join(homeDir, normalized.slice(2));
  }

  if (/^file:\/\//.test(normalized)) {
    normalized = fileURLToPath(normalized);
  }

  return normalizeAbsolutePath(normalized, cwd, flavor);
}

/**
 * Resolve an absolute path to its real target. Missing trailing segments are
 * appended to the real path of the nearest existing ancestor. Dangling
 * symlinks and unreadable paths fail closed.
 */
export async function resolveRealPath(
  target: string,
  flavor: PathFlavor = currentPathFlavor(),
): Promise<string> {
  const pathApi = pathForFlavor(flavor);
  const normalizedTarget = normalizeStoredAbsolutePath(target, flavor);
  let current = normalizedTarget;
  const remainder: string[] = [];

  while (true) {
    try {
      const real = await fs.realpath(current);
      const normalizedReal = normalizeStoredAbsolutePath(real, flavor);
      return remainder.length === 0
        ? normalizedReal
        : pathApi.join(normalizedReal, ...remainder.reverse());
    } catch (error) {
      if (!isNotFoundError(error)) {
        throw new Error(`Cannot resolve path ${current}: ${errorMessage(error)}`);
      }

      try {
        const stat = await fs.lstat(current);
        if (stat.isSymbolicLink()) {
          throw new Error(`Cannot resolve symlink ${current}: target is unavailable`);
        }
        throw new Error(`Cannot resolve existing path ${current}`);
      } catch (lstatError) {
        if (!isNotFoundError(lstatError)) throw lstatError;
      }

      const parent = pathApi.dirname(current);
      if (parent === current) {
        throw new Error(`Cannot resolve path ${normalizedTarget}: ${errorMessage(error)}`);
      }
      remainder.push(pathApi.basename(current));
      current = parent;
    }
  }
}

/** Normalize an agent-provided path and resolve it to its real filesystem target. */
export async function resolveAgentPath(
  input: string,
  cwd: string,
  options: ResolveAgentPathOptions = {},
): Promise<string> {
  const flavor = options.flavor ?? currentPathFlavor();
  const absolute = normalizeAgentPath(input, cwd, options);
  return resolveRealPath(absolute, flavor);
}
