import type {
  ContainerRequest,
  FilesystemPolicy,
  NetworkPolicy,
  UiPolicy,
} from "@microsoft/mxc-sdk/v1";
import { getConfigPath } from "./config.ts";
import { dedupePaths, isSamePath, type PathFlavor } from "./paths.ts";
import { effectiveWritableRoots, type Workspace } from "./workspace.ts";

/** Network is intentionally unrestricted; pi-mxc only restricts filesystem writes. */
export function allowAllNetwork(): NetworkPolicy {
  return {
    egress: { default: "allow" },
    ingress: { default: "allow", hostLoopback: "allow" },
  };
}

/** UI stays usable, but clipboard and synthetic input are denied. */
export function defaultUiPolicy(): UiPolicy {
  return {
    disable: false,
    clipboard: "none",
    allowInputInjection: false,
  };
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
 * Filesystem policy: read-only access to every volume root, except the
 * project root, temp directory, and whitelist entries which are read-write.
 * The config file is carved out read-only so shell processes cannot modify it.
 */
export function buildFilesystemPolicy(
  workspace: Workspace,
  whitelist: readonly string[],
): FilesystemPolicy {
  const configPath = getConfigPath(workspace);
  const readwritePaths = dedupePaths(
    effectiveWritableRoots(workspace, whitelist).filter(
      (root) => !isSamePath(root, configPath, workspace.flavor),
    ),
    workspace.flavor,
  );
  const readonlyPaths = dedupePaths(
    [...readOnlyRootsForFlavor(workspace.flavor), configPath],
    workspace.flavor,
  );
  return { readwritePaths, readonlyPaths };
}

export function cleanEnvironment(
  environment: NodeJS.ProcessEnv,
): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(environment)) {
    if (typeof value === "string") cleaned[key] = value;
  }
  return cleaned;
}

export interface CompilePolicyOptions {
  workspace: Workspace;
  whitelist: readonly string[];
  command: string;
  workingDirectory?: string;
  environment?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

/** Compile the canonical workspace and whitelist into an MXC container request. */
export function compilePolicy(options: CompilePolicyOptions): ContainerRequest {
  const { workspace, whitelist, command, workingDirectory, environment, timeoutMs } =
    options;
  return {
    command,
    filesystem: buildFilesystemPolicy(workspace, whitelist),
    network: allowAllNetwork(),
    ui: defaultUiPolicy(),
    workingDirectory: workingDirectory ?? workspace.cwd,
    ...(environment !== undefined
      ? { environment: cleanEnvironment(environment) }
      : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
}
