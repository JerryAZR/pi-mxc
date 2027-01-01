import {
  getShellConfig,
  type ShellConfig,
} from "@earendil-works/pi-coding-agent";
import { createAccessPolicy, type AccessFilesystemPolicy } from "./access-policy.ts";
import {
  buildBashCommand,
  prepareBashEnvironment,
} from "./bash-command.ts";
import { prepareLinuxFilesystemPolicy } from "./linux-filesystem.ts";
import {
  executeMxcRequest,
  type MxcSpawnFunction,
} from "./mxc-exec.ts";
import { compilePolicy, networkPolicyFor } from "./policy.ts";
import {
  hasSlirp4netns,
  type LinuxNetworkSupport,
} from "./support.ts";
import { errorMessage } from "./util.ts";
import { resolveProjectWorkspace } from "./workspace.ts";

const PROBE_OUTPUT = "pi-mxc-probe-ok";
const DEFAULT_PROBE_TIMEOUT_MS = 10_000;

export interface LinuxShellProbeResult {
  supported: boolean;
  reason?: string;
  networkSupport: LinuxNetworkSupport;
}

export interface LinuxShellProbeOptions {
  cwd: string;
  shellPath?: string;
  environment?: NodeJS.ProcessEnv;
  hasLinuxNetwork?: () => boolean;
  spawn?: MxcSpawnFunction;
  timeoutMs?: number;
}

interface ProbeOutcome {
  ok: boolean;
  reason?: string;
}

async function runProbe(
  options: LinuxShellProbeOptions,
  context: {
    shellConfig: ShellConfig;
    filesystem: AccessFilesystemPolicy;
    environment: Record<string, string>;
    workingDirectory: string;
    networkEnabled: boolean;
    timeoutMs: number;
  },
): Promise<ProbeOutcome> {
  const request = compilePolicy({
    command: buildBashCommand(
      `echo ${PROBE_OUTPUT}`,
      context.shellConfig,
    ),
    filesystem: prepareLinuxFilesystemPolicy(context.filesystem),
    network: networkPolicyFor("linux", context.networkEnabled),
    workingDirectory: context.workingDirectory,
    environment: context.environment,
    timeoutMs: context.timeoutMs,
  });
  const chunks: Buffer[] = [];
  try {
    const result = await executeMxcRequest(request, {
      onData: (data) => chunks.push(data),
      spawnTimeoutMs: context.timeoutMs,
      ...(options.spawn !== undefined ? { spawn: options.spawn } : {}),
    });
    if (result.timedOut) {
      return { ok: false, reason: `MXC shell probe timed out after ${context.timeoutMs}ms` };
    }
    if (result.exitCode !== 0) {
      return { ok: false, reason: `MXC shell probe exited with code ${result.exitCode}` };
    }
    if (!Buffer.concat(chunks).toString("utf8").includes(PROBE_OUTPUT)) {
      return { ok: false, reason: "MXC shell probe did not produce expected output" };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: errorMessage(error) };
  }
}

/**
 * Smoke-probe the Linux Bubblewrap sandbox before registering the shell tool.
 * Without slirp4netns only the network-off path is probed. With slirp4netns,
 * network-on and network-off are probed in parallel so a network-on launch
 * failure can be cached for the session without delaying startup twice.
 */
export async function probeLinuxShell(
  options: LinuxShellProbeOptions,
): Promise<LinuxShellProbeResult> {
  const workspace = await resolveProjectWorkspace(options.cwd);
  const accessPolicy = createAccessPolicy(workspace, []);
  const filesystem = accessPolicy.toMxcFilesystemPolicy();
  const environment = prepareBashEnvironment(options.environment ?? process.env);
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  let shellConfig: ShellConfig;
  try {
    shellConfig = getShellConfig(options.shellPath);
  } catch (error) {
    return {
      supported: false,
      reason: `No usable shell for the MXC sandbox: ${errorMessage(error)}`,
      networkSupport: "unknown",
    };
  }
  const context = {
    shellConfig,
    filesystem,
    environment,
    workingDirectory: workspace.cwd,
    timeoutMs,
  };
  const networkOffPromise = runProbe(options, {
    ...context,
    networkEnabled: false,
  });
  const hasNetwork = (options.hasLinuxNetwork ?? hasSlirp4netns)();
  const networkOnPromise: Promise<ProbeOutcome | undefined> = hasNetwork
    ? runProbe(options, { ...context, networkEnabled: true })
    : Promise.resolve(undefined);
  const [networkOff, networkOn] = await Promise.all([
    networkOffPromise,
    networkOnPromise,
  ]);

  if (!networkOff.ok) {
    const reason =
      networkOn !== undefined && !networkOn.ok && networkOn.reason !== networkOff.reason
        ? `network-off probe failed (${networkOff.reason}); network-on probe failed (${networkOn.reason})`
        : networkOff.reason;
    return {
      supported: false,
      reason: reason ?? "MXC shell probe failed",
      networkSupport: hasNetwork
        ? networkOn!.ok
          ? "supported"
          : "unsupported"
        : "unknown",
    };
  }
  if (networkOn === undefined) {
    return { supported: true, networkSupport: "unknown" };
  }
  return {
    supported: true,
    networkSupport: networkOn.ok ? "supported" : "unsupported",
  };
}
