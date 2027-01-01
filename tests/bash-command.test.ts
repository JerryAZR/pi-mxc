import assert from "node:assert/strict";
import test from "node:test";
import { isAbsolute } from "node:path";
import {
  buildBashCommand,
  buildPosixCommandLine,
  prepareBashEnvironment,
  quotePosixArgument,
} from "../src/bash-command.ts";

test("quotePosixArgument single-quotes arguments for POSIX shells", () => {
  assert.equal(quotePosixArgument(""), "''");
  assert.equal(quotePosixArgument("plain"), "'plain'");
  assert.equal(quotePosixArgument("a b"), "'a b'");
  assert.equal(quotePosixArgument("it's"), "'it'\\''s'");
  assert.equal(quotePosixArgument("line1\nline2"), "'line1\nline2'");
  assert.equal(
    buildPosixCommandLine(["/bin/bash", "-c", "echo 'hi'"]),
    "'/bin/bash' '-c' 'echo '\\''hi'\\'''",
  );

  const command = buildBashCommand("echo it's ok", {
    shell: "/bin/bash",
    args: ["-c"],
  });
  assert.equal(command, "'/bin/bash' '-c' 'echo it'\\''s ok'");
  assert.throws(
    () =>
      buildBashCommand("echo hi", {
        shell: "/bin/bash",
        args: ["-c"],
        commandTransport: "stdin",
      }),
    /Unsupported bash command transport/,
  );
});

test("prepareBashEnvironment defaults Linux Git SSH to a user-owned config", () => {
  const env = prepareBashEnvironment(
    { PATH: "/usr/bin" },
    {
      platform: "linux",
      homeDir: "/home/me",
      findUserSshConfig: () => "/home/me/.ssh/config",
    },
  );
  assert.equal(env.GIT_SSH_COMMAND, `ssh -F '/home/me/.ssh/config'`);
});

test("prepareBashEnvironment uses /dev/null when no user SSH config exists", () => {
  const env = prepareBashEnvironment(
    { PATH: "/usr/bin" },
    {
      platform: "linux",
      homeDir: "/home/me",
      findUserSshConfig: () => undefined,
    },
  );
  assert.equal(env.GIT_SSH_COMMAND, "ssh -F '/dev/null'");
});

test("prepareBashEnvironment preserves existing Git SSH settings", () => {
  for (const key of ["GIT_SSH_COMMAND", "GIT_SSH"]) {
    const env = prepareBashEnvironment(
      { [key]: "custom-ssh" },
      {
        platform: "linux",
        homeDir: "/home/me",
        findUserSshConfig: () => "/home/me/.ssh/config",
      },
    );
    assert.equal(env.GIT_SSH_COMMAND, key === "GIT_SSH_COMMAND" ? "custom-ssh" : undefined);
    assert.equal(env.GIT_SSH, key === "GIT_SSH" ? "custom-ssh" : undefined);
  }
});

test("prepareBashEnvironment leaves Git SSH unset off Linux", () => {
  const env = prepareBashEnvironment(
    { PATH: "/usr/bin" },
    {
      platform: "win32",
      homeDir: "/home/me",
      findUserSshConfig: () => "/home/me/.ssh/config",
    },
  );
  assert.equal(env.GIT_SSH_COMMAND, undefined);
});

test("prepareBashEnvironment ignores empty HOME and relative config paths", () => {
  const homeSeen: string[] = [];
  const env = prepareBashEnvironment(
    { PATH: "/usr/bin", HOME: "   " },
    {
      platform: "linux",
      findUserSshConfig: (homeDir) => {
        homeSeen.push(homeDir);
        return undefined;
      },
    },
  );
  assert.equal(env.GIT_SSH_COMMAND, "ssh -F '/dev/null'");
  assert.equal(homeSeen.length, 1);
  assert.ok(isAbsolute(homeSeen[0]!));
});
