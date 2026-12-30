import type { FilesystemPolicy } from "@microsoft/mxc-sdk/v1";
import { getConfigPath, isConfigPath } from "./config.ts";
import {
  dedupePaths,
  type PathFlavor,
} from "./paths.ts";
import type { Workspace } from "./workspace.ts";
import {
  createWriteScopeSet,
  type ScopeCoverage,
  type WriteScopeSet,
} from "./write-scopes.ts";

export type WriteDenialReason = "protected_config" | "outside_writable_roots";

export type WritableAccess =
  | { allowed: true; coveredBy: string }
  | { allowed: false; reason: WriteDenialReason };

export interface AccessPolicy {
  readonly workspace: Workspace;
  readonly whitelist: readonly string[];
  findCoverage(target: string): ScopeCoverage | undefined;
  findDescendantScopes(target: string): string[];
  cloneScopeSet(): WriteScopeSet;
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
 * target for write/edit/request_write_access; export produces the MXC policy
 * lists.
 */
export function createAccessPolicy(
  workspace: Workspace,
  whitelist: readonly string[],
): AccessPolicy {
  const scopeSet = createWriteScopeSet(workspace, whitelist);
  const configPath = getConfigPath(workspace);
  const readwritePaths = dedupePaths(
    [...scopeSet.defaultRoots, ...scopeSet.scopes],
    workspace.flavor,
  ).filter((root) => !isConfigPath(workspace, root));
  const readonlyPaths = dedupePaths(
    [...readOnlyRootsForFlavor(workspace.flavor), configPath],
    workspace.flavor,
  );

  return {
    workspace,
    whitelist: scopeSet.scopes,
    findCoverage(target) {
      return scopeSet.findCoverage(target);
    },
    findDescendantScopes(target) {
      return scopeSet.findDescendantScopes(target);
    },
    cloneScopeSet() {
      return scopeSet.clone();
    },
    checkWritable(target) {
      if (isConfigPath(workspace, target)) {
        return { allowed: false, reason: "protected_config" };
      }
      const coverage = scopeSet.findCoverage(target);
      if (coverage === undefined) {
        return { allowed: false, reason: "outside_writable_roots" };
      }
      return { allowed: true, coveredBy: coverage.scope };
    },
    toMxcFilesystemPolicy() {
      return {
        readwritePaths: [...readwritePaths],
        readonlyPaths: [...readonlyPaths],
      };
    },
  };
}
