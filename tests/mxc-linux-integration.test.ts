import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { serializeConfig } from "../src/config.ts";
import { createMxcBashOperations } from "../src/shell-operations.ts";
import type { StatusWriter } from "../src/status.ts";
import { detectMxcSupport } from "../src/support.ts";
import {
  configPathFor,
  recordingStatus,
  withTempDir,
} from "./helpers.ts";

const integrationSkip =
  process.platform !== "linux" || !(await detectMxcSupport()).supported;

async function runBash(
  project: string,
  script: string,
  options: {
    env?: NodeJS.ProcessEnv;
    timeout?: number;
    signal?: AbortSignal;
    status?: StatusWriter;
    hasLinuxNetwork?: () => boolean;
  } = {},
): Promise<{ exitCode: number | null; output: string }> {
  const chunks: Buffer[] = [];
  const operations = createMxcBashOperations({
    ...(options.status !== undefined ? { status: options.status } : {}),
    ...(options.hasLinuxNetwork !== undefined
      ? { hasLinuxNetwork: options.hasLinuxNetwork }
      : {}),
  });
  const result = await operations.exec(script, project, {
    onData: (data) => chunks.push(data),
    env: options.env ?? process.env,
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });
  return { exitCode: result.exitCode, output: Buffer.concat(chunks).toString("utf8") };
}

test(
  "bash operations stream output, pass env, preserve quoting, and exit codes",
  { skip: integrationSkip },
  async () => {
    await withTempDir(async (project) => {
      const script = [
        "printf '%s\\n' line1",
        `printf '%s\\n' "quote:\\"hi\\" backslash:C:\\\\Temp\\\\folder\\\\ and 'single'"`,
        'printf "env:%s\\n" "$PI_MXC_TEST"',
        'printf "stderr-line\\n" >&2',
        "exit 3",
      ].join("\n");
      const result = await runBash(project, script, {
        env: { ...process.env, PI_MXC_TEST: "env-ok" },
      });
      assert.equal(result.exitCode, 3);
      assert.match(result.output, /line1/);
      assert.ok(
        result.output.includes(`quote:"hi" backslash:C:\\Temp\\folder\\ and 'single'`),
        result.output,
      );
      assert.match(result.output, /env:env-ok/);
      assert.match(result.output, /stderr-line/);

      const errorResult = await runBash(project, "echo boom >&2; exit 1");
      assert.equal(errorResult.exitCode, 1);
      assert.match(errorResult.output, /boom/);
    });
  },
);

test(
  "bash operations enforce writable policy, materialize and protect config, and reload whitelist",
  { skip: integrationSkip },
  async () => {
    await withTempDir(
      async (base) => {
        const project = path.join(base, "project");
        const outside = path.join(base, "outside");
        await fs.mkdir(project);
        await fs.mkdir(outside);
        const configPath = configPathFor(project);
        const outsideFile = path.join(outside, "outside.txt");
        const allowedDir = path.join(outside, "allowed-dir");
        const allowedChild = path.join(allowedDir, "child.txt");
        const missingFile = path.join(outside, "missing.txt");
        await fs.mkdir(allowedDir);

        const script = [
          "printf 'PROJECT\\n' > project.txt && echo PROJECT:OK",
          "printf 'CONFIG\\n' > .pi-mxc.toml 2>/dev/null && echo CONFIG:OK || echo CONFIG:DENIED",
          "printf 'SIBLING\\n' > other.toml && echo SIBLING:OK",
          `printf 'OUTSIDE\\n' > '${outsideFile}' 2>/dev/null && echo OUTSIDE:OK || echo OUTSIDE:DENIED`,
          `printf 'MISSING\\n' > '${missingFile}' 2>/dev/null && echo MISSING:OK || echo MISSING:DENIED`,
        ].join("\n");

        const initial = await runBash(project, script);
        assert.equal(initial.exitCode, 0, initial.output);
        assert.match(initial.output, /PROJECT:OK/);
        assert.match(initial.output, /CONFIG:DENIED/);
        assert.match(initial.output, /SIBLING:OK/);
        assert.match(initial.output, /OUTSIDE:DENIED/);
        assert.match(initial.output, /MISSING:DENIED/);
        assert.equal(
          await fs.readFile(path.join(project, "project.txt"), "utf8").then((v) => v.trim()),
          "PROJECT",
        );
        assert.equal(
          await fs.stat(path.join(project, "other.toml")).then(() => true, () => false),
          true,
        );
        assert.equal(
          await fs.stat(configPath).then(() => true, () => false),
          true,
        );
        assert.match(await fs.readFile(configPath, "utf8"), /version = 1/);
        assert.equal(await fs.stat(outsideFile).then(() => true, () => false), false);
        assert.equal(await fs.stat(missingFile).then(() => true, () => false), false);

        await fs.writeFile(outsideFile, "seed\n", "utf8");
        const canonicalOutside = path.join(await fs.realpath(outside), "outside.txt");
        const canonicalAllowedDir = await fs.realpath(allowedDir);
        const canonicalMissing = path.join(await fs.realpath(outside), "missing.txt");
        await fs.writeFile(
          configPath,
          serializeConfig({
            version: 1,
            whitelist: [canonicalOutside, canonicalAllowedDir, canonicalMissing],
          }),
          "utf8",
        );

        const reloadedScript = [
          `printf 'now\\n' > '${outsideFile}' && echo OUTSIDE2:OK`,
          `printf 'child\\n' > '${allowedChild}' && echo DIRCHILD:OK`,
          `printf 'later\\n' > '${missingFile}' 2>/dev/null && echo MISSING2:OK || echo MISSING2:DENIED`,
        ].join("\n");
        const reloaded = await runBash(project, reloadedScript);
        assert.equal(reloaded.exitCode, 0, reloaded.output);
        assert.match(reloaded.output, /OUTSIDE2:OK/);
        assert.match(reloaded.output, /DIRCHILD:OK/);
        assert.match(reloaded.output, /MISSING2:DENIED/);
        assert.equal((await fs.readFile(outsideFile, "utf8")).trim(), "now");
        assert.equal((await fs.readFile(allowedChild, "utf8")).trim(), "child");
        assert.equal(await fs.stat(missingFile).then(() => true, () => false), false);

        await fs.writeFile(missingFile, "seed\n", "utf8");
        const created = await runBash(
          project,
          `printf 'later\\n' > '${missingFile}' && echo MISSING3:OK`,
        );
        assert.equal(created.exitCode, 0, created.output);
        assert.match(created.output, /MISSING3:OK/);
        assert.equal((await fs.readFile(missingFile, "utf8")).trim(), "later");
      },
      { parent: os.homedir(), prefix: ".pi-mxc-test-" },
    );
  },
);

test(
  "invalid config is reported and treated as an empty whitelist on Linux",
  { skip: integrationSkip },
  async () => {
    await withTempDir(async (project) => {
      await fs.writeFile(configPathFor(project), "version = 1\nwhitelist = [", "utf8");
      const status = recordingStatus();
      const result = await runBash(project, "echo DEFAULT_OK", {
        status: status.writer,
      });
      assert.equal(result.exitCode, 0);
      assert.match(result.output, /DEFAULT_OK/);
      assert.ok(
        status.messages().some((message) => message.includes("pi-mxc config error")),
      );
    });
  },
);

test(
  "bash operations time out and honor abort signals on Linux",
  { skip: integrationSkip },
  async () => {
    await withTempDir(async (project) => {
      const started = Date.now();
      await assert.rejects(
        runBash(project, "sleep 10; echo done", { timeout: 1 }),
        (error: unknown) => error instanceof Error && error.message === "timeout:1",
      );
      assert.ok(Date.now() - started < 5000);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 200);
      const abortStarted = Date.now();
      try {
        await assert.rejects(
          runBash(project, "sleep 10; echo done", { signal: controller.signal }),
          (error: unknown) => error instanceof Error && error.message === "aborted",
        );
      } finally {
        clearTimeout(timer);
      }
      assert.ok(Date.now() - abortStarted < 4000);

      const preAborted = new AbortController();
      preAborted.abort();
      await assert.rejects(
        runBash(project, "echo never", { signal: preAborted.signal }),
        (error: unknown) => error instanceof Error && error.message === "aborted",
      );
    });
  },
);

test(
  "symlink escape follows MXC's real-path policy on Linux",
  { skip: integrationSkip },
  async () => {
    await withTempDir(
      async (base) => {
        const project = path.join(base, "project");
        const outside = path.join(base, "outside");
        const projectLink = path.join(base, "project-link");
        await fs.mkdir(project);
        await fs.mkdir(outside);
        await fs.symlink(outside, path.join(project, "escape"), "dir");
        await fs.symlink(project, projectLink, "dir");

        const escapeResult = await runBash(
          project,
          "printf 'evil\\n' > escape/evil.txt 2>/dev/null && echo ESCAPE:OK || echo ESCAPE:DENIED",
        );
        assert.equal(escapeResult.exitCode, 0, escapeResult.output);
        assert.match(escapeResult.output, /ESCAPE:DENIED/);
        assert.equal(
          await fs.stat(path.join(outside, "evil.txt")).then(() => true, () => false),
          false,
        );

        const cwdResult = await runBash(
          projectLink,
          "printf 'ok\\n' > via-link.txt && echo CWD:OK",
        );
        assert.equal(cwdResult.exitCode, 0, cwdResult.output);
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

test(
  "Linux shell reports network degradation when network access is disabled",
  { skip: integrationSkip },
  async () => {
    await withTempDir(async (project) => {
      const status = recordingStatus();
      const result = await runBash(project, "echo ok", {
        status: status.writer,
        hasLinuxNetwork: () => false,
      });
      assert.equal(result.exitCode, 0);
      assert.ok(
        status
          .messages()
          .some((message) => message.includes("network access is disabled")),
      );
    });
  },
);
