import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function makeTempDir(prefix = "pi-mxc-test-", parent = os.tmpdir()): string {
  return fs.mkdtempSync(path.join(parent, prefix));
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
