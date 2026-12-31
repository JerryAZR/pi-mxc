import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBashCommand,
  buildPosixCommandLine,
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
