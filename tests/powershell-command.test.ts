import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPowerShellCommand,
  buildWindowsCommandLine,
  preparePowerShellEnvironment,
  quoteWindowsArgument,
} from "../src/powershell-command.ts";

test("quoteWindowsArgument follows Windows CreateProcess quoting rules", () => {
  assert.equal(quoteWindowsArgument(""), '""');
  assert.equal(quoteWindowsArgument("plain"), "plain");
  assert.equal(quoteWindowsArgument("a b"), '"a b"');
  assert.equal(quoteWindowsArgument('a"b'), '"a\\"b"');
  assert.equal(
    quoteWindowsArgument("C:\\Program Files\\dir\\"),
    '"C:\\Program Files\\dir\\\\"',
  );
  assert.equal(quoteWindowsArgument('a\\"b'), '"a\\\\\\"b"');
});

test("buildWindowsCommandLine joins quoted arguments", () => {
  assert.equal(
    buildWindowsCommandLine([
      "C:\\Program Files\\x.exe",
      "-Command",
      'Write-Output "hi"',
    ]),
    '"C:\\Program Files\\x.exe" -Command "Write-Output \\"hi\\""',
  );
});

test("buildPowerShellCommand adds pi's UTF-8 prefix and 5.1 exit suffix", () => {
  const powershellConfig = {
    shell: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"],
  };
  const commandLine = buildPowerShellCommand('Write-Output "hi"', powershellConfig);

  assert.ok(
    commandLine.startsWith(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}',
    ),
  );
  assert.ok(commandLine.includes('Write-Output \\"hi\\"'));
  assert.ok(commandLine.includes('NativeCommandError*'));
  assert.ok(commandLine.endsWith('exit 1"'));
});

test("buildPowerShellCommand omits the 5.1 suffix for pwsh and trailing backticks", () => {
  const pwshConfig = {
    shell: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
    args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"],
  };
  const pwshLine = buildPowerShellCommand("Write-Output hi", pwshConfig);
  assert.ok(!pwshLine.includes("NativeCommandError*"));
  assert.ok(pwshLine.includes("try { [Console]::OutputEncoding"));

  const windowsCommands = buildPowerShellCommand("Get-ChildItem `", {
    shell: "powershell.exe",
    args: ["-NoProfile", "-Command"],
  });
  assert.ok(!windowsCommands.includes("NativeCommandError*"));
});

test("preparePowerShellEnvironment defaults Git SSH to native OpenSSH on Windows", () => {
  const nativeSsh = "C:\\Windows\\System32\\OpenSSH\\ssh.exe";
  const env = preparePowerShellEnvironment(
    { PATH: "C:\\Windows" },
    { platform: "win32", findNativeSsh: () => nativeSsh },
  );

  assert.equal(env.GIT_SSH_COMMAND, "C:/Windows/System32/OpenSSH/ssh.exe");
  assert.equal(env.POWERSHELL_TELEMETRY_OPTOUT, "1");
});

test("preparePowerShellEnvironment preserves existing Git SSH settings", () => {
  const nativeSsh = "C:\\Windows\\System32\\OpenSSH\\ssh.exe";
  for (const key of ["GIT_SSH_COMMAND", "git_ssh", "GIT_SSH"]) {
    const env = preparePowerShellEnvironment(
      { [key]: "custom-ssh" },
      { platform: "win32", findNativeSsh: () => nativeSsh },
    );

    assert.equal(env.GIT_SSH_COMMAND, key.toLowerCase() === "git_ssh_command" ? "custom-ssh" : undefined);
    assert.equal(env[key], "custom-ssh");
  }
});

test("preparePowerShellEnvironment leaves Git SSH unset off Windows or without native ssh", () => {
  const nativeSsh = "C:\\Windows\\System32\\OpenSSH\\ssh.exe";
  const offWindows = preparePowerShellEnvironment(
    {},
    { platform: "linux", findNativeSsh: () => nativeSsh },
  );
  const missingNativeSsh = preparePowerShellEnvironment(
    {},
    { platform: "win32", findNativeSsh: () => undefined },
  );

  assert.equal(offWindows.GIT_SSH_COMMAND, undefined);
  assert.equal(missingNativeSsh.GIT_SSH_COMMAND, undefined);
});
