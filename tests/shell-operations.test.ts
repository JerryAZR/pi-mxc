import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPowerShellCommand,
  buildWindowsCommandLine,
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
