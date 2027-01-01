import { access as fsAccess, constants as fsConstants } from "node:fs/promises";
import {
  createLocalBashOperations,
  createLocalPowerShellOperations,
  getShellConfig,
  type BashOperations,
  type PowerShellOperations,
} from "@earendil-works/pi-coding-agent";
import {
  buildBashCommand,
  prepareBashEnvironment,
} from "./bash-command.ts";
import { ensureConfigExists } from "./config.ts";
import { applyConfigStatus, resolveEffectivePolicy } from "./effective-policy.ts";
import {
  executeMxcRequest,
  MxcLaunchError,
  type MxcSpawnFunction,
} from "./mxc-exec.ts";
import { prepareLinuxFilesystemPolicy } from "./linux-filesystem.ts";
import { compilePolicy, networkPolicyFor } from "./policy.ts";
import {
  buildPowerShellCommand,
  preparePowerShellEnvironment,
} from "./powershell-command.ts";
import { setNetworkDegraded, type StatusWriter } from "./status.ts";
import {
  hasSlirp4netns,
  type LinuxNetworkSupportCache,
} from "./support.ts";
import { errorMessage } from "./util.ts";
import { resolveProjectWorkspace } from "./workspace.ts";

const MAX_TIMEOUT_MS = 2_147_483_647;
const MAX_TIMEOUT_SECONDS = MAX_TIMEOUT_MS / 1000;

function resolveTimeoutMs(timeout: number | undefined): number | undefined {
  if (timeout === undefined) return undefined;
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new Error("Invalid timeout: must be a finite number of seconds");
  }
  const timeoutMs = timeout * 1000;
  if (timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`Invalid timeout: maximum is ${MAX_TIMEOUT_SECONDS} seconds`);
  }
  return Math.ceil(timeoutMs);
}

export interface MxcPowerShellOperationsOptions {
  status?: StatusWriter;
  localOperations?: PowerShellOperations;
  spawn?: MxcSpawnFunction;
}

export interface MxcBashOperationsOptions {
  status?: StatusWriter;
  localOperations?: BashOperations;
  spawn?: MxcSpawnFunction;
  hasLinuxNetwork?: () => boolean;
  networkCache?: LinuxNetworkSupportCache;
  shellPath?: string;
}

interface MxcShellOperationsConfig {
  shellName: string;
  platform: "win32" | "linux";
  status?: StatusWriter;
  localOperations: BashOperations;
  spawn?: MxcSpawnFunction;
  hasLinuxNetwork?: () => boolean;
  networkCache?: LinuxNetworkSupportCache;
  buildCommand: (command: string) => string;
  prepareEnvironment: (env: NodeJS.ProcessEnv | undefined) => Record<string, string>;
}

/**
 * Shared MXC shell orchestration: builds the command and access policy, runs
 * MXC, and falls back to the local shell with status reporting when MXC cannot
 * be launched. The writable config is reloaded for every command so permission
 * changes take effect immediately.
 */
function createMxcShellOperations(
  config: MxcShellOperationsConfig,
): BashOperations {
  const { status } = config;
  const networkCache = config.networkCache ?? { support: "unknown" };

  return {
    async exec(command, cwd, { onData, signal, timeout, env }) {
      if (signal?.aborted) throw new Error("aborted");

      const timeoutMs = resolveTimeoutMs(timeout);
      const fullCommand = config.buildCommand(command);
      const commandEnvironment = config.prepareEnvironment(env);
      const hasLinuxNetwork =
        config.hasLinuxNetwork ?? (() => hasSlirp4netns());
      const linuxNetworkDisabled =
        config.platform === "linux" &&
        (!hasLinuxNetwork() || networkCache.support === "unsupported");

      try {
        await fsAccess(cwd, fsConstants.F_OK);
      } catch {
        throw new Error(
          `Working directory does not exist: ${cwd}\nCannot execute ${config.shellName} commands.`,
        );
      }

      const workspace = await resolveProjectWorkspace(cwd);
      const configIssues = await ensureConfigExists(workspace);
      const resolved = await resolveEffectivePolicy(workspace);
      applyConfigStatus(status, [...configIssues, ...resolved.issues]);
      const rawFilesystem = resolved.policy.toMxcFilesystemPolicy();
      const filesystem =
        config.platform === "linux"
          ? prepareLinuxFilesystemPolicy(rawFilesystem)
          : rawFilesystem;

      const buildRequest = (networkDisabled: boolean) =>
        compilePolicy({
          command: fullCommand,
          filesystem,
          network: networkPolicyFor(config.platform, !networkDisabled),
          workingDirectory: resolved.policy.workspace.cwd,
          environment: commandEnvironment,
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        });

      const networkAttempts =
        config.platform === "linux" && !linuxNetworkDisabled
          ? [false, true]
          : [linuxNetworkDisabled];
      let result;
      let launchError: MxcLaunchError | undefined;
      for (const networkDisabled of networkAttempts) {
        if (signal?.aborted) throw new Error("aborted");
        try {
          result = await executeMxcRequest(buildRequest(networkDisabled), {
            onData,
            ...(signal !== undefined ? { signal } : {}),
            ...(config.spawn !== undefined ? { spawn: config.spawn } : {}),
            onSpawned: () => {
              if (config.platform === "linux" && !networkDisabled) {
                networkCache.support = "supported";
              }
              status?.clearIssue("sandbox");
              if (status !== undefined) {
                setNetworkDegraded(status, networkDisabled);
              }
            },
          });
          break;
        } catch (error) {
          if (error instanceof MxcLaunchError) {
            if (config.platform === "linux" && !networkDisabled) {
              networkCache.support = "unsupported";
            }
            if (signal?.aborted) throw new Error("aborted");
            launchError = error;
            continue;
          }
          if (
            !(
              error instanceof Error &&
              (error.message === "aborted" || error.message.startsWith("timeout:"))
            )
          ) {
            status?.setIssue(
              "sandbox",
              `MXC shell error (${errorMessage(error)})`,
            );
          }
          throw error;
        }
      }

      if (result === undefined) {
        status?.setIssue(
          "sandbox",
          `MXC shell sandbox unavailable (${errorMessage(launchError)}); ${config.shellName} is unsandboxed`,
        );
        return config.localOperations.exec(command, cwd, {
          onData,
          signal,
          timeout,
          env,
        });
      }

      if (signal?.aborted) throw new Error("aborted");
      if (result.timedOut) {
        throw new Error(`timeout:${timeout ?? 0}`);
      }
      return { exitCode: result.exitCode };
    },
  };
}

export function createMxcPowerShellOperations(
  options: MxcPowerShellOperationsOptions = {},
): PowerShellOperations {
  return createMxcShellOperations({
    shellName: "PowerShell",
    platform: "win32",
    status: options.status,
    localOperations:
      options.localOperations ?? createLocalPowerShellOperations(),
    spawn: options.spawn,
    buildCommand: (command) => buildPowerShellCommand(command),
    prepareEnvironment: preparePowerShellEnvironment,
  });
}

export function createMxcBashOperations(
  options: MxcBashOperationsOptions = {},
): BashOperations {
  return createMxcShellOperations({
    shellName: "bash",
    platform: "linux",
    status: options.status,
    localOperations:
      options.localOperations ??
      createLocalBashOperations({ shellPath: options.shellPath }),
    spawn: options.spawn,
    hasLinuxNetwork: options.hasLinuxNetwork,
    networkCache: options.networkCache,
    buildCommand: (command) =>
      buildBashCommand(command, getShellConfig(options.shellPath)),
    prepareEnvironment: prepareBashEnvironment,
  });
}
