import os from "node:os";
import { isConfigPath } from "./config.ts";
import { resolveRealPath } from "./path-resolver.ts";
import {
  currentPathFlavor,
  dedupePaths,
  isPathWithin,
  normalizeAbsolutePath,
  type PathFlavor,
} from "./paths.ts";

/** Normalized session workspace and the hardcoded default writable roots. */
export interface Workspace {
  readonly projectRoot: string;
  readonly cwd: string;
  readonly tmpDir: string;
  readonly flavor: PathFlavor;
}

export interface WorkspaceInit {
  projectRoot: string;
  cwd?: string;
  tmpDir?: string;
  flavor?: PathFlavor;
}

export function createWorkspace(init: WorkspaceInit): Workspace {
  const flavor = init.flavor ?? currentPathFlavor();
  const projectRoot = normalizeAbsolutePath(init.projectRoot, init.projectRoot, flavor);
  const cwdSource = init.cwd ?? projectRoot;
  const cwd = normalizeAbsolutePath(cwdSource, cwdSource, flavor);
  const tmpSource = init.tmpDir ?? os.tmpdir();
  const tmpDir = normalizeAbsolutePath(tmpSource, tmpSource, flavor);
  return { projectRoot, cwd, tmpDir, flavor };
}

async function resolveExistingPath(value: string, flavor: PathFlavor): Promise<string> {
  try {
    return await resolveRealPath(value, flavor);
  } catch {
    return normalizeAbsolutePath(value, value, flavor);
  }
}

/** Create a workspace whose roots are canonical real paths. */
export async function createResolvedWorkspace(init: WorkspaceInit): Promise<Workspace> {
  const base = createWorkspace(init);
  const [projectRoot, tmpDir] = await Promise.all([
    resolveExistingPath(base.projectRoot, base.flavor),
    resolveExistingPath(base.tmpDir, base.flavor),
  ]);
  // Keep cwd lexical so relative-agent-path semantics match pi's file tools.
  return createWorkspace({ projectRoot, cwd: base.cwd, tmpDir, flavor: base.flavor });
}

/** Hardcoded writable roots: the project root and the OS temp directory. */
export function defaultWritableRoots(workspace: Workspace): string[] {
  return dedupePaths([workspace.projectRoot, workspace.tmpDir], workspace.flavor);
}

/** All writable roots currently in effect: defaults plus whitelist entries. */
export function effectiveWritableRoots(
  workspace: Workspace,
  whitelist: readonly string[],
): string[] {
  return dedupePaths([...defaultWritableRoots(workspace), ...whitelist], workspace.flavor);
}

/** Return the first writable root that covers `target`, if any. */
export function findCoveringWritableRoot(
  workspace: Workspace,
  roots: readonly string[],
  target: string,
): string | undefined {
  return roots.find((root) => isPathWithin(root, target, workspace.flavor));
}

export type WritableAccess =
  | { allowed: true; coveredBy: string }
  | { allowed: false };

/**
 * Single writable-path decision used by both permission edits and tool hooks:
 * is `target` covered by the defaults or whitelist?
 */
export function checkWritablePath(
  workspace: Workspace,
  whitelist: readonly string[],
  target: string,
): WritableAccess {
  if (isConfigPath(workspace, target)) return { allowed: false };
  const coveredBy = findCoveringWritableRoot(
    workspace,
    effectiveWritableRoots(workspace, whitelist),
    target,
  );
  return coveredBy === undefined ? { allowed: false } : { allowed: true, coveredBy };
}
