import type {
  ContainerRequest,
  NetworkPolicy,
  UiPolicy,
} from "@microsoft/mxc-sdk/v1";
import type { AccessPolicy } from "./access-policy.ts";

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
  policy: AccessPolicy;
  command: string;
  workingDirectory?: string;
  environment?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

/** Compile an access policy into an MXC container request. */
export function compilePolicy(options: CompilePolicyOptions): ContainerRequest {
  const { policy, command, workingDirectory, environment, timeoutMs } =
    options;
  return {
    command,
    filesystem: policy.toMxcFilesystemPolicy(),
    network: allowAllNetwork(),
    ui: defaultUiPolicy(),
    workingDirectory: workingDirectory ?? policy.workspace.cwd,
    ...(environment !== undefined
      ? { environment: cleanEnvironment(environment) }
      : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
}
