import { existsSync } from "node:fs";
import { win32 } from "node:path";
import {
  getPowerShellConfig,
  type ShellConfig,
} from "@earendil-works/pi-coding-agent";
import { cleanEnvironment } from "./util.ts";

// Our PowerShell command envelope, initially borrowed from pi's built-in
// backend: force UTF-8 output and compensate for Windows PowerShell 5.1's
// native-stderr exit-code quirk while keeping its -Command success rules.
const UTF8_OUTPUT_PREFIX =
  "try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}\n";
const WINDOWS_POWERSHELL_EXIT_SUFFIX =
  '\n;\nif ($?) { exit 0 }\nif (($LASTEXITCODE -eq 0) -and ("$($Error[0].FullyQualifiedErrorId)" -like "NativeCommandError*")) { exit 0 }\nexit 1';

let cachedPowerShellConfig: ShellConfig | undefined;

export function resolvePowerShellConfig(): ShellConfig {
  if (!cachedPowerShellConfig || !existsSync(cachedPowerShellConfig.shell)) {
    cachedPowerShellConfig = getPowerShellConfig();
  }
  return cachedPowerShellConfig;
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

function hasEnvironmentVariable(
  env: Record<string, string>,
  lowerCaseName: string,
): boolean {
  return Object.keys(env).some((key) => key.toLowerCase() === lowerCaseName);
}

function findNativeWindowsOpenSsh(): string | undefined {
  if (process.platform !== "win32") return undefined;
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
  const sshPath = win32.join(systemRoot, "System32", "OpenSSH", "ssh.exe");
  return existsSync(sshPath) ? sshPath : undefined;
}

export function preparePowerShellEnvironment(
  environment: NodeJS.ProcessEnv | undefined,
  options: {
    platform?: NodeJS.Platform;
    findNativeSsh?: () => string | undefined;
  } = {},
): Record<string, string> {
  const env = cleanEnvironment(environment ?? process.env);
  if (!hasEnvironmentVariable(env, "powershell_telemetry_optout")) {
    env.POWERSHELL_TELEMETRY_OPTOUT = "1";
  }

  const platform = options.platform ?? process.platform;
  if (
    platform === "win32" &&
    !hasEnvironmentVariable(env, "git_ssh_command") &&
    !hasEnvironmentVariable(env, "git_ssh")
  ) {
    const nativeSsh = (options.findNativeSsh ?? findNativeWindowsOpenSsh)();
    if (nativeSsh) {
      // Git for Windows invokes MSYS sh when GIT_SSH_COMMAND contains
      // backslashes; forward slashes let Git exec the native ssh directly.
      env.GIT_SSH_COMMAND = nativeSsh.replaceAll("\\", "/");
    }
  }
  return env;
}
