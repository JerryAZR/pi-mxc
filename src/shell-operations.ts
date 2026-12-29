import { existsSync } from "node:fs";
import { access as fsAccess, constants as fsConstants } from "node:fs/promises";
import os from "node:os";
import { win32 } from "node:path";
import {
  createLocalPowerShellOperations,
  getPowerShellConfig,
  type PowerShellOperations,
  type ShellConfig,
} from "@earendil-works/pi-coding-agent";
import type { ContainerRequest } from "@microsoft/mxc-sdk/v1";
import { createAccessPolicy } from "./access-policy.ts";
import { ensureConfigDirectory, loadConfig } from "./config.ts";
import { compilePolicy, cleanEnvironment } from "./policy.ts";
import { errorMessage } from "./util.ts";
import { createResolvedWorkspace } from "./workspace.ts";

const MAX_TIMEOUT_MS = 2_147_483_647;
const MAX_TIMEOUT_SECONDS = MAX_TIMEOUT_MS / 1000;

// Our PowerShell command envelope, initially borrowed from pi's built-in
// backend: force UTF-8 output and compensate for Windows PowerShell 5.1's
// native-stderr exit-code quirk while keeping its -Command success rules.
const UTF8_OUTPUT_PREFIX =
  "try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}\n";
const WINDOWS_POWERSHELL_EXIT_SUFFIX =
  '\n;\nif ($?) { exit 0 }\nif (($LASTEXITCODE -eq 0) -and ("$($Error[0].FullyQualifiedErrorId)" -like "NativeCommandError*")) { exit 0 }\nexit 1';

let cachedPowerShellConfig: ShellConfig | undefined;
let cachedSpawn: Promise<typeof import("@microsoft/mxc-sdk/v1").spawn> | undefined;

type SpawnFunction = (request: ContainerRequest) => Promise<{
  standardOutput: NodeJS.ReadableStream | null;
  standardError: NodeJS.ReadableStream | null;
  wait(): Promise<{ exitCode: number; timedOut: boolean }>;
  kill(): void;
  dispose(): void;
}>;

function loadSpawn(): Promise<typeof import("@microsoft/mxc-sdk/v1").spawn> {
  cachedSpawn ??= import("@microsoft/mxc-sdk/v1").then((module) => module.spawn);
  return cachedSpawn;
}

export interface MxcPowerShellOperationsOptions {
  onStatus?: (message: string | undefined) => void;
  localOperations?: PowerShellOperations;
  spawn?: SpawnFunction;
}

function resolvePowerShellConfig(): ShellConfig {
  if (!cachedPowerShellConfig || !existsSync(cachedPowerShellConfig.shell)) {
    cachedPowerShellConfig = getPowerShellConfig();
  }
  return cachedPowerShellConfig;
}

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

/** Quote one argument using the Windows CreateProcess/CRT command-line rules. */
export function quoteWindowsArgument(argument: string): string {
  if (argument.length === 0) return '""';
  if (!/[\s"]/.test(argument)) return argument;

  let quoted = '"';
  let backslashes = 0;
  for (const character of argument) {
    if (character === "\\") {
      backslashes += 1;
      continue;
    }
    if (character === '"') {
      quoted += "\\".repeat(backslashes * 2 + 1);
      quoted += '"';
      backslashes = 0;
      continue;
    }
    if (backslashes > 0) {
      quoted += "\\".repeat(backslashes);
      backslashes = 0;
    }
    quoted += character;
  }
  quoted += "\\".repeat(backslashes * 2);
  quoted += '"';
  return quoted;
}

/** Build a Windows command line from an executable and its arguments. */
export function buildWindowsCommandLine(args: readonly string[]): string {
  return args.map(quoteWindowsArgument).join(" ");
}

/** Build the complete command line pi's PowerShell tool would execute. */
export function buildPowerShellCommand(
  command: string,
  shellConfig: ShellConfig = resolvePowerShellConfig(),
): string {
  const suffix =
    win32.basename(shellConfig.shell).toLowerCase() === "powershell.exe" &&
    !command.endsWith("`")
      ? WINDOWS_POWERSHELL_EXIT_SUFFIX
      : "";
  const script = `${UTF8_OUTPUT_PREFIX}${command}${suffix}`;
  return buildWindowsCommandLine([shellConfig.shell, ...shellConfig.args, script]);
}

function addPowerShellEnvironment(
  environment: NodeJS.ProcessEnv | undefined,
): Record<string, string> {
  const env = cleanEnvironment(environment ?? process.env);
  const hasTelemetryOptOut = Object.keys(env).some(
    (key) => key.toLowerCase() === "powershell_telemetry_optout",
  );
  if (!hasTelemetryOptOut) env.POWERSHELL_TELEMETRY_OPTOUT = "1";
  return env;
}

function streamDone(
  stream: NodeJS.ReadableStream | null,
  onData: (data: Buffer) => void,
): Promise<void> {
  if (stream === null) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      reject(error instanceof Error ? error : new Error(String(error)));
    };

    stream.on("data", (chunk: Buffer | string) => {
      onData(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    stream.once("end", finish);
    stream.once("close", finish);
    stream.once("error", fail);

    const readable = stream as NodeJS.ReadableStream & {
      readableEnded?: boolean;
      destroyed?: boolean;
    };
    if (readable.readableEnded || readable.destroyed) finish();
  });
}

/**
 * PowerShell operations backed by MXC ProcessContainer. The writable roots are
 * reloaded from `.pi/mxc-config.toml` for every command so permission changes
 * take effect without restarting the session.
 */
export function createMxcPowerShellOperations(
  options: MxcPowerShellOperationsOptions = {},
): PowerShellOperations {
  const reportStatus = options.onStatus;
  const localOperations = options.localOperations ?? createLocalPowerShellOperations();

  return {
    async exec(command, cwd, { onData, signal, timeout, env }) {
      if (signal?.aborted) throw new Error("aborted");

      const timeoutMs = resolveTimeoutMs(timeout);
      const shellConfig = resolvePowerShellConfig();
      const fullCommand = buildPowerShellCommand(command, shellConfig);
      const commandEnvironment = addPowerShellEnvironment(env);

      try {
        await fsAccess(cwd, fsConstants.F_OK);
      } catch {
        throw new Error(
          `Working directory does not exist: ${cwd}\nCannot execute PowerShell commands.`,
        );
      }

      const workspace = await createResolvedWorkspace({
        projectRoot: cwd,
        tmpDir: os.tmpdir(),
      });
      let configWarning: string | undefined;
      try {
        await ensureConfigDirectory(workspace);
      } catch (error) {
        configWarning = `MXC config file is not write-protected (${errorMessage(error)})`;
        reportStatus?.(configWarning);
      }

      const loaded = await loadConfig(workspace);
      const whitelist = loaded.ok ? loaded.config.whitelist : [];
      const policy = createAccessPolicy(workspace, whitelist);

      const request = compilePolicy({
        policy,
        command: fullCommand,
        environment: commandEnvironment,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });

      let proc: Awaited<ReturnType<SpawnFunction>>;
      try {
        const spawn = options.spawn ?? (await loadSpawn());
        proc = await spawn(request);
      } catch (error) {
        reportStatus?.(
          `MXC shell sandbox unavailable (${errorMessage(error)}); PowerShell is unsandboxed`,
        );
        return localOperations.exec(command, cwd, { onData, signal, timeout, env });
      }
      if (configWarning === undefined) reportStatus?.(undefined);

      const outputDone = Promise.all([
        streamDone(proc.standardOutput, onData),
        streamDone(proc.standardError, onData),
      ]);

      const onAbort = (): void => {
        try {
          proc.kill();
        } catch {
          // Process already exited or was disposed; the wait result decides.
        }
      };

      if (signal !== undefined) {
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }

      try {
        const [waitResult] = await Promise.all([proc.wait(), outputDone]);

        if (signal?.aborted) throw new Error("aborted");
        if (waitResult.timedOut) {
          throw new Error(`timeout:${timeout ?? 0}`);
        }
        return { exitCode: waitResult.exitCode };
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            (error.message === "aborted" || error.message.startsWith("timeout:"))
          )
        ) {
          reportStatus?.(`MXC shell error (${errorMessage(error)})`);
        }
        throw error;
      } finally {
        signal?.removeEventListener("abort", onAbort);
        proc.dispose();
      }
    },
  };
}
