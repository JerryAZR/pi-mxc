import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { getConfigPath, serializeConfig } from "../src/config.ts";
import { createMxcPowerShellOperations } from "../src/shell-operations.ts";
import {
  createStatusController,
  PI_MXC_STATUS_KEY,
  type StatusWriter,
} from "../src/status.ts";
import { detectMxcSupport } from "../src/support.ts";
import { createWorkspace } from "../src/workspace.ts";
import { withTempDir } from "./helpers.ts";

const integrationSkip = !(await detectMxcSupport()).supported;

function configPathFor(projectRoot: string): string {
  return getConfigPath(createWorkspace({ projectRoot }));
}

function psLiteral(value: string): string {
  return value.replaceAll("'", "''");
}

function recordingStatus(): { writer: StatusWriter; messages: () => string[] } {
  const messages: string[] = [];
  return {
    writer: {
      setIssue(_source, message) {
        messages.push(message);
      },
      clearIssue() {},
    },
    messages: () => messages,
  };
}

async function runPowerShell(
  project: string,
  script: string,
  options: {
    env?: NodeJS.ProcessEnv;
    timeout?: number;
    signal?: AbortSignal;
    status?: StatusWriter;
  } = {},
): Promise<{ exitCode: number | null; output: string }> {
  const chunks: Buffer[] = [];
  const operations = createMxcPowerShellOperations(
    options.status !== undefined ? { status: options.status } : {},
  );
  const result = await operations.exec(script, project, {
    onData: (data) => chunks.push(data),
    env: options.env ?? process.env,
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });
  return { exitCode: result.exitCode, output: Buffer.concat(chunks).toString("utf8") };
}

test(
  "PowerShell operations stream output, pass env, preserve quoting, and exit codes",
  { skip: integrationSkip },
  async () => {
    await withTempDir(async (project) => {
      const script = [
        '$text = "line1" + [Environment]::NewLine + "quote:""hi"" backslash:C:\\Temp\\folder\\"',
        "Write-Output $text",
        'Write-Output "env:$env:PI_MXC_TEST"',
        '[Console]::Error.WriteLine("stderr-line")',
        "exit 3",
      ].join("\n");
      const result = await runPowerShell(project, script, {
        env: { ...process.env, PI_MXC_TEST: "env-ok" },
      });
      assert.equal(result.exitCode, 3);
      assert.match(result.output, /line1/);
      assert.ok(
        result.output.includes('quote:"hi" backslash:C:\\Temp\\folder\\'),
        result.output,
      );
      assert.match(result.output, /env:env-ok/);
      assert.match(result.output, /stderr-line/);

      const errorResult = await runPowerShell(project, 'Write-Error "boom"');
      assert.equal(errorResult.exitCode, 1);
    });
  },
);

test(
  "sandboxed git runs and uses native OpenSSH without the MSYS shell",
  { skip: integrationSkip },
  async () => {
    await withTempDir(async (project) => {
      const env: NodeJS.ProcessEnv = { ...process.env };
      for (const key of Object.keys(env)) {
        const lower = key.toLowerCase();
        if (lower === "git_ssh_command" || lower === "git_ssh") delete env[key];
      }
      const script = [
        'Write-Output "SSH:$env:GIT_SSH_COMMAND"',
        "git --version",
        "git ls-remote ssh://git@127.0.0.1:1/pi-mxc-ssh-test 2>&1",
        'Write-Output "GIT_EXIT:$LASTEXITCODE"',
        "exit 0",
      ].join("\n");

      const result = await runPowerShell(project, script, { env, timeout: 20 });
      assert.equal(result.exitCode, 0, result.output);
      const sshLine = result.output
        .split(/\r?\n/)
        .find((line) => line.startsWith("SSH:"));
      assert.ok(sshLine, result.output);
      assert.match(
        sshLine,
        /^SSH:[A-Za-z]:\/.*\/System32\/OpenSSH\/ssh\.exe$/i,
      );
      assert.match(result.output, /git version \d+\./);
      assert.match(result.output, /GIT_EXIT:[1-9]\d*/);
      assert.doesNotMatch(
        result.output,
        /NtCreateDirectoryObject|msys-2\.0|sh\.exe.*fatal error/i,
      );
    });
  },
);

test(
  "PowerShell operations enforce writable policy, protect config, and reload whitelist",
  { skip: integrationSkip },
  async () => {
    await withTempDir(
      async (base) => {
        const project = path.join(base, "project");
        const outsideDir = path.join(base, "outside");
        const outsideFile = path.join(outsideDir, "outside.txt");
        await fs.mkdir(project);
        await fs.mkdir(outsideDir);
        const configPath = configPathFor(project);
        const configName = path.basename(configPath);

        const script = [
          "function TryWrite($path, $label) {",
          "  try { Set-Content -LiteralPath $path -Value $label -ErrorAction Stop; Write-Output ($label + ':OK') }",
          "  catch { Write-Output ($label + ':DENIED') }",
          "}",
          "TryWrite 'project.txt' 'PROJECT'",
          `TryWrite '${psLiteral(configName)}' 'CONFIG'`,
          "TryWrite 'other.toml' 'SIBLING'",
          `TryWrite '${psLiteral(outsideFile)}' 'OUTSIDE'`,
        ].join("\n");

        const result = await runPowerShell(project, script);
        assert.equal(result.exitCode, 0);
        assert.match(result.output, /PROJECT:OK/);
        assert.match(result.output, /CONFIG:DENIED/);
        assert.match(result.output, /SIBLING:OK/);
        assert.match(result.output, /OUTSIDE:DENIED/);
        assert.equal(await fs.stat(path.join(project, "project.txt")).then(() => true, () => false), true);
        assert.equal(await fs.stat(path.join(project, "other.toml")).then(() => true, () => false), true);
        assert.equal(await fs.stat(configPath).then(() => true, () => false), false);
        assert.equal(await fs.stat(outsideFile).then(() => true, () => false), false);

        const canonicalOutside = path.join(await fs.realpath(outsideDir), "outside.txt");
        await fs.writeFile(
          configPath,
          serializeConfig({ version: 1, whitelist: [canonicalOutside] }),
          "utf8",
        );

        const reloaded = await runPowerShell(
          project,
          [
            `Get-Content -LiteralPath '${psLiteral(configName)}' -ErrorAction Stop | Out-Null`,
            "Write-Output 'READ:OK'",
            `try { Set-Content -LiteralPath '${psLiteral(outsideFile)}' -Value 'now' -ErrorAction Stop; Write-Output 'OUTSIDE2:OK' } catch { Write-Output 'OUTSIDE2:DENIED' }`,
          ].join("\n"),
        );
        assert.equal(reloaded.exitCode, 0);
        assert.match(reloaded.output, /READ:OK/);
        assert.match(reloaded.output, /OUTSIDE2:OK/);
        assert.equal(
          await fs.readFile(outsideFile, "utf8").then((value) => value.trim()),
          "now",
        );
      },
      { parent: os.homedir(), prefix: ".pi-mxc-test-" },
    );
  },
);

test(
  "invalid config is reported and treated as an empty whitelist",
  { skip: integrationSkip },
  async () => {
    await withTempDir(async (project) => {
      await fs.writeFile(configPathFor(project), "version = 1\nwhitelist = [", "utf8");
      const status = recordingStatus();
      const result = await runPowerShell(project, "Write-Output 'DEFAULT_OK'", {
        status: status.writer,
      });
      assert.equal(result.exitCode, 0);
      assert.match(result.output, /DEFAULT_OK/);
      assert.ok(
        status.messages().some((message) => message.includes("Invalid pi-mxc config")),
      );
    });
  },
);

test(
  "path-region whitelist entries cover expected paths only",
  { skip: integrationSkip },
  async () => {
    await withTempDir(
      async (base) => {
        const project = path.join(base, "project");
        const outside = path.join(base, "outside");
        await Promise.all([fs.mkdir(project), fs.mkdir(outside)]);
        const allowedFile = path.join(outside, "allowed.txt");
        const siblingFile = path.join(outside, "sibling.txt");
        const allowedDir = path.join(outside, "allowed-dir");
        const childFile = path.join(allowedDir, "child.txt");
        const unlistedFile = path.join(outside, "unlisted.txt");
        await fs.mkdir(allowedDir);

        const script = [
          "function TryWrite($path, $label) {",
          "  try { Set-Content -LiteralPath $path -Value $label -ErrorAction Stop; Write-Output ($label + ':OK') }",
          "  catch { Write-Output ($label + ':DENIED') }",
          "}",
          `TryWrite '${psLiteral(allowedFile)}' 'FILE'`,
          `TryWrite '${psLiteral(siblingFile)}' 'SIBLING'`,
          `TryWrite '${psLiteral(childFile)}' 'DIRCHILD'`,
          `TryWrite '${psLiteral(unlistedFile)}' 'UNLISTED'`,
        ].join("\n");

        await fs.writeFile(
          configPathFor(project),
          serializeConfig({ version: 1, whitelist: [allowedFile, allowedDir] }),
          "utf8",
        );
        const result = await runPowerShell(project, script);
        assert.equal(result.exitCode, 0);
        assert.match(result.output, /FILE:OK/);
        assert.match(result.output, /SIBLING:DENIED/);
        assert.match(result.output, /DIRCHILD:OK/);
        assert.match(result.output, /UNLISTED:DENIED/);
        assert.equal(await fs.stat(allowedFile).then(() => true, () => false), true);
        assert.equal(await fs.stat(siblingFile).then(() => true, () => false), false);
        assert.equal(await fs.stat(childFile).then(() => true, () => false), true);
        assert.equal(await fs.stat(unlistedFile).then(() => true, () => false), false);
      },
      { parent: os.homedir(), prefix: ".pi-mxc-test-" },
    );
  },
);

test(
  "PowerShell operations time out and honor abort signals",
  { skip: integrationSkip },
  async () => {
    await withTempDir(async (project) => {
      const started = Date.now();
      await assert.rejects(
        runPowerShell(project, "Start-Sleep -Seconds 10; Write-Output done", {
          timeout: 1,
        }),
        (error: unknown) => error instanceof Error && error.message === "timeout:1",
      );
      assert.ok(Date.now() - started < 5000);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 200);
      const abortStarted = Date.now();
      try {
        await assert.rejects(
          runPowerShell(project, "Start-Sleep -Seconds 10; Write-Output done", {
            signal: controller.signal,
          }),
          (error: unknown) => error instanceof Error && error.message === "aborted",
        );
      } finally {
        clearTimeout(timer);
      }
      assert.ok(Date.now() - abortStarted < 4000);

      const preAborted = new AbortController();
      preAborted.abort();
      await assert.rejects(
        runPowerShell(project, "Write-Output never", { signal: preAborted.signal }),
        (error: unknown) => error instanceof Error && error.message === "aborted",
      );
    });
  },
);

test(
  "shell orchestration clears config and sandbox issues as they resolve",
  { skip: process.platform !== "win32" },
  async () => {
    await withTempDir(async (project) => {
      const configPath = configPathFor(project);
      await fs.writeFile(configPath, "version = 1\nwhitelist = [", "utf8");
      const statuses: Array<[string, string | undefined]> = [];
      const status = createStatusController();
      status.bind({
        setStatus(key: string, text: string | undefined) {
          statuses.push([key, text]);
        },
      });
      let failSpawn = true;
      const fakeProcess = {
        standardOutput: null,
        standardError: null,
        wait: async () => ({ exitCode: 0, timedOut: false }),
        kill() {},
        dispose() {},
      };
      const operations = createMxcPowerShellOperations({
        status,
        spawn: async () => {
          if (failSpawn) throw new Error("mxc down");
          return fakeProcess;
        },
        localOperations: {
          exec: async () => ({ exitCode: 0 }),
        },
      });

      await operations.exec("cmd", project, { onData() {}, env: process.env });
      assert.match(statuses.at(-1)?.[1] ?? "", /PowerShell is unsandboxed/);

      await fs.writeFile(configPath, "version = 1\nwhitelist = []\n", "utf8");
      failSpawn = false;
      await operations.exec("cmd", project, { onData() {}, env: process.env });
      assert.deepEqual(statuses.at(-1), [PI_MXC_STATUS_KEY, undefined]);
    });
  },
);

test(
  "PowerShell operations fall back to local PowerShell when MXC cannot launch and report status",
  { skip: process.platform !== "win32" },
  async () => {
    await withTempDir(async (project) => {
      const status = recordingStatus();
      let localCalls = 0;
      const output: Buffer[] = [];
      const operations = createMxcPowerShellOperations({
        status: status.writer,
        spawn: async () => {
          throw new Error("mxc boom");
        },
        localOperations: {
          exec: async (command, _cwd, options) => {
            localCalls += 1;
            options.onData(Buffer.from(`local:${command}`));
            return { exitCode: 7 };
          },
        },
      });
      const result = await operations.exec("Get-ChildItem", project, {
        onData: (data) => output.push(data),
        env: process.env,
      });
      assert.equal(localCalls, 1);
      assert.equal(result.exitCode, 7);
      assert.equal(Buffer.concat(output).toString("utf8"), "local:Get-ChildItem");
      assert.ok(
        status
          .messages()
          .some(
            (message) =>
              message.includes("PowerShell is unsandboxed") && message.includes("mxc boom"),
          ),
      );
    });
  },
);

test(
  "symlink escape and junction cwd follow MXC's real-path policy",
  { skip: integrationSkip },
  async () => {
    await withTempDir(
      async (base) => {
        const project = path.join(base, "project");
        const outside = path.join(base, "outside");
        const projectLink = path.join(base, "project-link");
        await fs.mkdir(project);
        await fs.mkdir(outside);

        try {
          await fs.symlink(outside, path.join(project, "escape"), "junction");
          await fs.symlink(project, projectLink, "junction");
        } catch {
          return;
        }

        const escapeResult = await runPowerShell(
          project,
          "try { Set-Content -LiteralPath '.\\escape\\evil.txt' -Value evil -ErrorAction Stop; Write-Output 'ESCAPE:OK' } catch { Write-Output 'ESCAPE:DENIED' }",
        );
        assert.equal(escapeResult.exitCode, 0);
        assert.match(escapeResult.output, /ESCAPE:DENIED/);
        assert.equal(
          await fs.stat(path.join(outside, "evil.txt")).then(() => true, () => false),
          false,
        );

        const cwdResult = await runPowerShell(
          projectLink,
          "try { Set-Content -LiteralPath 'via-link.txt' -Value ok -ErrorAction Stop; Write-Output 'CWD:OK' } catch { Write-Output 'CWD:DENIED' }",
        );
        assert.equal(cwdResult.exitCode, 0);
        assert.match(cwdResult.output, /CWD:OK/);
        assert.equal(
          await fs.stat(path.join(project, "via-link.txt")).then(() => true, () => false),
          true,
        );
      },
      { parent: os.homedir(), prefix: ".pi-mxc-test-" },
    );
  },
);
