import assert from "node:assert/strict";
import test from "node:test";
import {
  prepareMxcFilesystemPolicy,
  type LinuxHostFilesystem,
} from "../src/mxc-filesystem.ts";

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

test("prepareMxcFilesystemPolicy adapts Linux paths to existing Bubblewrap mounts", () => {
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
  const prepared = prepareMxcFilesystemPolicy(
    {
      readwritePaths: ["/project", "/tmp", "/missing-grant", "/grant"],
      readonlyPaths: ["/", "/project/.pi-mxc.toml", "/missing-readonly"],
    },
    { platform: "linux", host },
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

test("prepareMxcFilesystemPolicy does not shadow an exact writable root with a root grant", () => {
  const host = fakeHost({
    existing: ["/home", "/etc", "/tmp"],
    roots: ["/home", "/etc", "/tmp", "/dev"],
  });
  const prepared = prepareMxcFilesystemPolicy(
    { readwritePaths: ["/home"], readonlyPaths: ["/"] },
    { platform: "linux", host },
  );

  assert.deepEqual(prepared, {
    readwritePaths: ["/home"],
    readonlyPaths: ["/etc", "/tmp"],
  });
});

test("prepareMxcFilesystemPolicy leaves non-Linux policies unchanged", () => {
  const policy = {
    readwritePaths: ["C:\\Work"],
    readonlyPaths: ["C:\\", "C:\\Work\\.pi-mxc.toml"],
    deniedPaths: ["C:\\Secret"],
  };
  const prepared = prepareMxcFilesystemPolicy(policy, { platform: "win32" });
  assert.deepEqual(prepared, policy);
});

test("prepareMxcFilesystemPolicy keeps /tmp readable when it is not a writable root", () => {
  const host = fakeHost({
    existing: ["/tmp", "/etc", "/work"],
    roots: ["/dev", "/tmp", "/etc"],
  });
  const prepared = prepareMxcFilesystemPolicy(
    { readwritePaths: ["/work"], readonlyPaths: ["/"] },
    { platform: "linux", host },
  );
  assert.deepEqual(prepared, {
    readwritePaths: ["/work"],
    readonlyPaths: ["/tmp", "/etc"],
  });
});
