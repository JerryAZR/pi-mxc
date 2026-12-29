import { access as fsAccess, constants as fsConstants } from "node:fs/promises";
import {
  createLocalPowerShellOperations,
  type PowerShellOperations,
} from "@earendil-works/pi-coding-agent";
import { resolveEffectivePolicy, summarizeConfigIssues } from "./effective-policy.ts";
import {
  executeMxcRequest,
  MxcLaunchError,
  type MxcSpawnFunction,
} from "./mxc-exec.ts";
import { compilePolicy } from "./policy.ts";
import {
  buildPowerShellCommand,
  preparePowerShellEnvironment,
  resolvePowerShellConfig,
} from "./powershell-command.ts";
import type { StatusWriter } from "./status.ts";
import { errorMessage } from "./util.ts";
import { resolveProjectWorkspace } from "./workspace.ts";

export {
  buildPowerShellCommand,
  buildWindowsCommandLine,
  quoteWindowsArgument,
} from "./powershell-command.ts";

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

/**
 * Orchestrates PowerShell tool execution: builds the command and access
 * policy, runs MXC, and falls back to local PowerShell with status reporting
 * when MXC cannot be launched. The writable config is reloaded for every
 * command so permission changes take effect immediately.
 */
export function createMxcPowerShellOperations(
  options: MxcPowerShellOperationsOptions = {},
): PowerShellOperations {
  const status = options.status;
  const localOperations = options.localOperations ?? createLocalPowerShellOperations();

  return {
    async exec(command, cwd, { onData, signal, timeout, env }) {
      if (signal?.aborted) throw new Error("aborted");

      const timeoutMs = resolveTimeoutMs(timeout);
      const shellConfig = resolvePowerShellConfig();
      const fullCommand = buildPowerShellCommand(command, shellConfig);
      const commandEnvironment = preparePowerShellEnvironment(env);

      try {
        await fsAccess(cwd, fsConstants.F_OK);
      } catch {
        throw new Error(
          `Working directory does not exist: ${cwd}\nCannot execute PowerShell commands.`,
        );
      }

      const workspace = await resolveProjectWorkspace(cwd);
      const resolved = await resolveEffectivePolicy(workspace);
      if (resolved.issues.length > 0) {
        status?.setIssue(
          "config",
          `Invalid pi-mxc config (${summarizeConfigIssues(resolved.issues)}); using default writable roots`,
        );
      } else {
        status?.clearIssue("config");
      }

      const request = compilePolicy({
        policy: resolved.policy,
        command: fullCommand,
        environment: commandEnvironment,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });

      let result;
      try {
        result = await executeMxcRequest(request, {
          onData,
          ...(signal !== undefined ? { signal } : {}),
          ...(options.spawn !== undefined ? { spawn: options.spawn } : {}),
          onSpawned: () => status?.clearIssue("sandbox"),
        });
      } catch (error) {
        if (error instanceof MxcLaunchError) {
          status?.setIssue(
            "sandbox",
            `MXC shell sandbox unavailable (${errorMessage(error)}); PowerShell is unsandboxed`,
          );
          return localOperations.exec(command, cwd, { onData, signal, timeout, env });
        }

        if (
          !(
            error instanceof Error &&
            (error.message === "aborted" || error.message.startsWith("timeout:"))
          )
        ) {
          status?.setIssue("sandbox", `MXC shell error (${errorMessage(error)})`);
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
