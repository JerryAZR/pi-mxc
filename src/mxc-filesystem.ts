import { accessSync, constants as fsConstants, existsSync, readdirSync, statSync } from "node:fs";
import type { FilesystemPolicy } from "@microsoft/mxc-sdk/v1";
import { dedupePaths } from "./paths.ts";

export interface LinuxHostFilesystem {
  exists(path: string): boolean;
  isReadable(path: string): boolean;
  listRootPaths(): string[];
}

/**
 * MXC's Bubblewrap backend mounts synthetic device nodes under /dev. Binding
 * "/" read-only overlays /dev with the host tree and makes /dev/null
 * unwritable, so the POSIX root is expanded into accessible top-level paths
 * excluding /dev instead. /tmp stays a normal root entry: when it is a default
 * writable root the exact-path deduplication keeps it read-write.
 */
const RESERVED_LINUX_ROOT_PATHS = new Set(["/dev"]);

function isReadablePath(target: string): boolean {
  try {
    statSync(target);
    accessSync(target, fsConstants.R_OK);
    return true;
  } catch {
    return false;
  }
}

const linuxHostFilesystem: LinuxHostFilesystem = {
  exists(path) {
    return existsSync(path);
  },
  isReadable: isReadablePath,
  listRootPaths() {
    return readdirSync("/").map((name) => `/${name}`);
  },
};

export interface PrepareMxcFilesystemPolicyOptions {
  platform?: NodeJS.Platform;
  host?: LinuxHostFilesystem;
}

/**
 * Adapt the logical filesystem policy to the selected MXC backend. Bubblewrap
 * requires every listed path to exist, and the POSIX root read-only pseudo
 * entry expands into concrete readable roots. Other platforms keep the
 * policy unchanged.
 */
export function prepareMxcFilesystemPolicy(
  filesystem: FilesystemPolicy,
  options: PrepareMxcFilesystemPolicyOptions = {},
): FilesystemPolicy {
  const readwritePaths = filesystem.readwritePaths ?? [];
  const readonlyPaths = filesystem.readonlyPaths ?? [];
  const platform = options.platform ?? process.platform;

  if (platform !== "linux") {
    return {
      readwritePaths: [...readwritePaths],
      readonlyPaths: [...readonlyPaths],
      ...(filesystem.deniedPaths !== undefined
        ? { deniedPaths: [...filesystem.deniedPaths] }
        : {}),
    };
  }

  const host = options.host ?? linuxHostFilesystem;
  const readwrite = dedupePaths(
    readwritePaths.filter((path) => host.exists(path)),
    "posix",
  );
  const rootEntries = host
    .listRootPaths()
    .filter((path) => !RESERVED_LINUX_ROOT_PATHS.has(path))
    .filter((path) => host.isReadable(path));
  const readonly = dedupePaths(
    [...rootEntries, ...readonlyPaths.filter((path) => path !== "/")].filter((path) =>
      host.exists(path),
    ),
    "posix",
  ).filter((path) => !readwrite.includes(path));

  return { readwritePaths: readwrite, readonlyPaths: readonly };
}
