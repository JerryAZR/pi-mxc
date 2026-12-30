import os from "node:os";
import { resolveRealPath } from "./path-resolver.ts";
import {
  currentPathFlavor,
  normalizeAbsolutePath,
  type PathFlavor,
} from "./paths.ts";

/** Normalized session workspace; default writable roots live in AccessPolicy. */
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

/** Resolve the standard workspace for a pi project cwd. */
export function resolveProjectWorkspace(projectRoot: string): Promise<Workspace> {
  return createResolvedWorkspace({ projectRoot, tmpDir: os.tmpdir() });
}


