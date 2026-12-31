import { access as fsAccess, constants as fsConstants } from "node:fs/promises";
import {
  createLocalBashOperations,
  createLocalPowerShellOperations,
  type BashOperations,
  type PowerShellOperations,
} from "@earendil-works/pi-coding-agent";
import { buildBashCommand } from "./bash-command.ts";
import { ensureConfigExists } from "./config.ts";
import { applyConfigStatus, resolveEffectivePolicy } from "./effective-policy.ts";
import {
  executeMxcRequest,
  MxcLaunchError,
  type MxcSpawnFunction,
} from "./mxc-exec.ts";
import { prepareMxcFilesystemPolicy } from "./mxc-filesystem.ts";
import { compilePolicy, networkPolicyFor } from "./policy.ts";
import {
  buildPowerShellCommand,
  preparePowerShellEnvironment,
} from "./powershell-command.ts";
import type { StatusWriter } from "./status.ts";
import {
  hasSlirp4netns,
  LINUX_NETWORK_DISABLED_WARNING,
} from "./support.ts";
import { cleanEnvironment, errorMessage } from "./util.ts";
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
  platform?: NodeJS.Platform;
  hasLinuxNetwork?: () => boolean;
}

export interface MxcBashOperationsOptions {
  status?: StatusWriter;
  localOperations?: BashOperations;
  spawn?: MxcSpawnFunction;
  platform?: NodeJS.Platform;
  hasLinuxNetwork?: () => boolean;
}

interface MxcShellOperationsConfig {
  shellName: string;
  status?: StatusWriter;
  localOperations: BashOperations;
  spawn?: MxcSpawnFunction;
  platform: NodeJS.Platform;
  hasLinuxNetwork: () => boolean;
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

  return {
    async exec(command, cwd, { onData, signal, timeout, env }) {
      if (signal?.aborted) throw new Error("aborted");

      const timeoutMs = resolveTimeoutMs(timeout);
      const fullCommand = config.buildCommand(command);
      const commandEnvironment = config.prepareEnvironment(env);
      const linuxNetworkDisabled =
        config.platform === "linux" && !config.hasLinuxNetwork();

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

      const request = compilePolicy({
        command: fullCommand,
        filesystem: prepareMxcFilesystemPolicy(
          resolved.policy.toMxcFilesystemPolicy(),
          { platform: config.platform },
        ),
        network: networkPolicyFor(config.platform, !linuxNetworkDisabled),
        workingDirectory: resolved.policy.workspace.cwd,
        environment: commandEnvironment,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });

      let result;
      try {
        result = await executeMxcRequest(request, {
          onData,
          ...(signal !== undefined ? { signal } : {}),
          ...(config.spawn !== undefined ? { spawn: config.spawn } : {}),
          onSpawned: () => {
            status?.clearIssue("sandbox");
            if (linuxNetworkDisabled) {
              status?.setIssue("network", LINUX_NETWORK_DISABLED_WARNING);
            }
          },
        });
      } catch (error) {
        if (error instanceof MxcLaunchError) {
          status?.setIssue(
            "sandbox",
            `MXC shell sandbox unavailable (${errorMessage(error)}); ${config.shellName} is unsandboxed`,
          );
          return config.localOperations.exec(command, cwd, {
            onData,
            signal,
            timeout,
            env,
          });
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
    status: options.status,
    localOperations:
      options.localOperations ?? createLocalPowerShellOperations(),
    spawn: options.spawn,
    platform: options.platform ?? process.platform,
    hasLinuxNetwork: options.hasLinuxNetwork ?? (() => hasSlirp4netns()),
    buildCommand: (command) => buildPowerShellCommand(command),
    prepareEnvironment: preparePowerShellEnvironment,
  });
}

export function createMxcBashOperations(
  options: MxcBashOperationsOptions = {},
): BashOperations {
  return createMxcShellOperations({
    shellName: "bash",
    status: options.status,
    localOperations: options.localOperations ?? createLocalBashOperations(),
    spawn: options.spawn,
    platform: options.platform ?? process.platform,
    hasLinuxNetwork: options.hasLinuxNetwork ?? (() => hasSlirp4netns()),
    buildCommand: (command) => buildBashCommand(command),
    prepareEnvironment: (env) => cleanEnvironment(env ?? process.env),
  });
}
