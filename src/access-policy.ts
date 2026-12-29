import type { FilesystemPolicy } from "@microsoft/mxc-sdk/v1";
import { getConfigPath } from "./config.ts";
import {
  dedupePaths,
  isPathWithin,
  isSamePath,
  type PathFlavor,
} from "./paths.ts";
import type { Workspace } from "./workspace.ts";

export type WriteDenialReason = "protected_config" | "outside_writable_roots";

export type WritableAccess =
  | { allowed: true; coveredBy: string }
  | { allowed: false; reason: WriteDenialReason };

export interface AccessPolicy {
  readonly workspace: Workspace;
  readonly whitelist: readonly string[];
  checkWritable(target: string): WritableAccess;
  toMxcFilesystemPolicy(): FilesystemPolicy;
}

function readOnlyRootsForFlavor(flavor: PathFlavor): string[] {
  if (flavor === "windows") {
    const roots: string[] = [];
    for (let code = "A".charCodeAt(0); code <= "Z".charCodeAt(0); code += 1) {
      roots.push(`${String.fromCharCode(code)}:\\`);
    }
    return roots;
  }
  return ["/"];
}

/**
 * Single source of truth for filesystem write access. Queries decide one
 * target for write/edit/edit_permissions; export produces the MXC policy lists.
 */
export function createAccessPolicy(
  workspace: Workspace,
  whitelist: readonly string[],
): AccessPolicy {
  const policyWhitelist = [...whitelist];
  const configPath = getConfigPath(workspace);
  const effectiveRoots = dedupePaths(
    [workspace.projectRoot, workspace.tmpDir, ...policyWhitelist],
    workspace.flavor,
  );
  const readwritePaths = effectiveRoots.filter(
    (root) => !isSamePath(root, configPath, workspace.flavor),
  );
  const readonlyPaths = dedupePaths(
    [...readOnlyRootsForFlavor(workspace.flavor), configPath],
    workspace.flavor,
  );

  return {
    workspace,
    whitelist: policyWhitelist,
    checkWritable(target) {
      if (isSamePath(configPath, target, workspace.flavor)) {
        return { allowed: false, reason: "protected_config" };
      }
      const coveredBy = effectiveRoots.find((root) =>
        isPathWithin(root, target, workspace.flavor),
      );
      return coveredBy === undefined
        ? { allowed: false, reason: "outside_writable_roots" }
        : { allowed: true, coveredBy };
    },
    toMxcFilesystemPolicy() {
      return {
        readwritePaths: [...readwritePaths],
        readonlyPaths: [...readonlyPaths],
      };
    },
  };
}
