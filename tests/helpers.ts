import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getConfigPath } from "../src/config.ts";
import type { StatusWriter } from "../src/status.ts";
import { createWorkspace } from "../src/workspace.ts";

export function makeTempDir(prefix = "pi-mxc-test-", parent = os.tmpdir()): string {
  return fs.mkdtempSync(path.join(parent, prefix));
}

/** Match production's async realpath, which expands Windows 8.3 short names. */
export function canonicalPathSync(target: string): string {
  return fs.realpathSync.native(target);
}

export async function withTempDir(
  fn: (dir: string) => Promise<void>,
  options: { prefix?: string; parent?: string } = {},
): Promise<void> {
  const dir = makeTempDir(options.prefix, options.parent);
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function configPathFor(projectRoot: string): string {
  return getConfigPath(createWorkspace({ projectRoot }));
}

export function recordingStatus(): { writer: StatusWriter; messages: () => string[] } {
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
