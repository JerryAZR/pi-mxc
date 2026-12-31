import assert from "node:assert/strict";
import test from "node:test";
import {
  prepareLinuxFilesystemPolicy,
  type LinuxHostFilesystem,
} from "../src/linux-filesystem.ts";

function fakeHost(options: {
  existing: readonly string[];
  readable?: readonly string[];
  roots: readonly string[];
}): LinuxHostFilesystem {
  const existing = new Set(options.existing);
  const readable = new Set(options.readable ?? options.existing);
  return {
    exists: (path) => existing.has(path),
    isReadable: (path) => readable.has(path),
    listRootPaths: () => [...options.roots],
  };
}

test("prepareLinuxFilesystemPolicy adapts Linux paths to existing Bubblewrap mounts", () => {
  const host = fakeHost({
    existing: [
      "/project",
      "/tmp",
      "/grant",
      "/project/.pi-mxc.toml",
      "/dev",
      "/proc",
      "/etc",
      "/home",
      "/opt",
      "/root",
    ],
    readable: ["/project", "/tmp", "/grant", "/project/.pi-mxc.toml", "/etc", "/home", "/opt"],
    roots: ["/dev", "/proc", "/tmp", "/etc", "/home", "/opt", "/root"],
  });
  const prepared = prepareLinuxFilesystemPolicy(
    {
      readwritePaths: ["/project", "/tmp", "/missing-grant", "/grant"],
      readonlyPaths: ["/", "/project/.pi-mxc.toml", "/missing-readonly"],
    },
    host,
  );

  assert.deepEqual(prepared, {
    readwritePaths: ["/project", "/tmp", "/grant"],
    readonlyPaths: [
      "/etc",
      "/home",
      "/opt",
      "/project/.pi-mxc.toml",
    ],
  });
});

test("prepareLinuxFilesystemPolicy does not shadow an exact writable root with a root grant", () => {
  const host = fakeHost({
    existing: ["/home", "/etc", "/tmp"],
    roots: ["/home", "/etc", "/tmp", "/dev"],
  });
  const prepared = prepareLinuxFilesystemPolicy(
    { readwritePaths: ["/home"], readonlyPaths: ["/"] },
    host,
  );

  assert.deepEqual(prepared, {
    readwritePaths: ["/home"],
    readonlyPaths: ["/etc", "/tmp"],
  });
});

test("prepareLinuxFilesystemPolicy keeps /tmp readable when it is not a writable root", () => {
  const host = fakeHost({
    existing: ["/tmp", "/etc", "/work"],
    roots: ["/dev", "/tmp", "/etc"],
  });
  const prepared = prepareLinuxFilesystemPolicy(
    { readwritePaths: ["/work"], readonlyPaths: ["/"] },
    host,
  );
  assert.deepEqual(prepared, {
    readwritePaths: ["/work"],
    readonlyPaths: ["/tmp", "/etc"],
  });
});
