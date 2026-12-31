import {
  getShellConfig,
  type ShellConfig,
} from "@earendil-works/pi-coding-agent";

export function resolveBashConfig(): ShellConfig {
  return getShellConfig();
}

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
  shellConfig: ShellConfig = resolveBashConfig(),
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
