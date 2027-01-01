import { statSync } from "node:fs";
import os from "node:os";
import { isAbsolute, join } from "node:path";
import {
  getShellConfig,
  type ShellConfig,
} from "@earendil-works/pi-coding-agent";
import { cleanEnvironment } from "./util.ts";

/** Quote one argument using POSIX shell single-quoting rules. */
export function quotePosixArgument(argument: string): string {
  if (argument.length === 0) return "''";
  return `'${argument.replaceAll("'", "'\\''")}'`;
}

/** Build a POSIX command line from an executable and its arguments. */
export function buildPosixCommandLine(args: readonly string[]): string {
  return args.map(quotePosixArgument).join(" ");
}

/** Build the complete command line pi's bash tool would execute. */
export function buildBashCommand(
  command: string,
  shellConfig: ShellConfig = getShellConfig(),
): string {
  if (
    shellConfig.commandTransport !== undefined &&
    shellConfig.commandTransport !== "argv"
  ) {
    throw new Error(
      `Unsupported bash command transport: ${shellConfig.commandTransport}`,
    );
  }
  return buildPosixCommandLine([shellConfig.shell, ...shellConfig.args, command]);
}

function defaultFindUserSshConfig(homeDir: string): string | undefined {
  if (!isAbsolute(homeDir)) return undefined;
  const configPath = join(homeDir, ".ssh", "config");
  try {
    return statSync(configPath).isFile() ? configPath : undefined;
  } catch {
    return undefined;
  }
}

export interface PrepareBashEnvironmentOptions {
  platform?: NodeJS.Platform;
  homeDir?: string;
  findUserSshConfig?: (homeDir: string) => string | undefined;
}

/**
 * Prepare the bash child environment. On Linux, OpenSSH rejects host
 * root-owned system config files because they appear as nobody-owned inside
 * MXC's user namespace, so Git SSH is pointed at a user-owned config file (or
 * /dev/null when none exists) while the system-wide config is bypassed.
 */
export function prepareBashEnvironment(
  environment: NodeJS.ProcessEnv | undefined,
  options: PrepareBashEnvironmentOptions = {},
): Record<string, string> {
  const env = cleanEnvironment(environment ?? process.env);
  const platform = options.platform ?? process.platform;
  if (
    platform === "linux" &&
    env.GIT_SSH_COMMAND === undefined &&
    env.GIT_SSH === undefined
  ) {
    const homeDir =
      options.homeDir?.trim() || env.HOME?.trim() || os.homedir();
    const userConfig = (
      options.findUserSshConfig ?? defaultFindUserSshConfig
    )(homeDir);
    const configPath = userConfig ?? "/dev/null";
    env.GIT_SSH_COMMAND = `ssh -F ${quotePosixArgument(configPath)}`;
  }
  return env;
}
