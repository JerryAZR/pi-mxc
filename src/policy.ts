import type {
  ContainerRequest,
  FilesystemPolicy,
  NetworkPolicy,
  UiPolicy,
} from "@microsoft/mxc-sdk/v1";
import { cleanEnvironment } from "./util.ts";

/** Unrestricted network policy for backends that support ingress and host loopback. */
export function allowAllNetwork(): NetworkPolicy {
  return {
    egress: { default: "allow" },
    ingress: { default: "allow", hostLoopback: "allow" },
  };
}

/** Deny all network access on backends that support directional policies. */
export function denyAllNetwork(): NetworkPolicy {
  return {
    egress: { default: "deny" },
    ingress: { default: "deny", hostLoopback: "deny" },
  };
}

/**
 * Bubblewrap enforces egress through slirp and always uses a private network
 * namespace, so it rejects ingress/host-loopback allow policies. When network
 * is available only outbound egress is opened.
 */
export function linuxNetworkPolicy(networkEnabled: boolean): NetworkPolicy {
  if (!networkEnabled) return denyAllNetwork();
  return {
    egress: { default: "allow" },
    ingress: { default: "deny", hostLoopback: "deny" },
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

/** Select the network policy shape supported by the target backend. */
export function networkPolicyFor(
  platform: NodeJS.Platform,
  networkEnabled: boolean,
): NetworkPolicy {
  if (platform === "linux") return linuxNetworkPolicy(networkEnabled);
  return networkEnabled ? allowAllNetwork() : denyAllNetwork();
}

export interface CompilePolicyOptions {
  command: string;
  filesystem: FilesystemPolicy;
  network: NetworkPolicy;
  workingDirectory: string;
  environment?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

/** Assemble a ContainerRequest from already-prepared policy inputs. */
export function compilePolicy(options: CompilePolicyOptions): ContainerRequest {
  const { command, filesystem, network, workingDirectory, environment, timeoutMs } =
    options;
  return {
    command,
    filesystem,
    network,
    ui: defaultUiPolicy(),
    workingDirectory,
    ...(environment !== undefined
      ? { environment: cleanEnvironment(environment) }
      : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
}
