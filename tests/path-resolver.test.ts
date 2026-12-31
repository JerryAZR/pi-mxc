import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  normalizeAgentPath,
  resolveAgentPath,
  resolveRealPath,
} from "../src/path-resolver.ts";
import { currentPathFlavor } from "../src/paths.ts";
import { createAccessPolicy } from "../src/access-policy.ts";
import { createWorkspace } from "../src/workspace.ts";
import { makeTempDir } from "./helpers.ts";

const windowsOnly = process.platform === "win32";

test("normalizes relative paths against cwd", () => {
  assert.equal(
    normalizeAgentPath("src\\file.ts", "D:\\Work\\proj", { flavor: "windows" }),
    "D:\\Work\\proj\\src\\file.ts",
  );
  assert.equal(
    normalizeAgentPath("../outside/file.txt", "C:\\Work\\proj\\", { flavor: "windows" }),
    "C:\\Work\\outside\\file.txt",
  );
  assert.equal(
    normalizeAgentPath("sub/../file.txt", "/work/proj", { flavor: "posix" }),
    "/work/proj/file.txt",
  );
});

test("expands tilde like pi file tools", () => {
  assert.equal(
    normalizeAgentPath("~/file.txt", "C:\\Work\\proj", {
      flavor: "windows",
      homeDir: "C:\\Users\\me",
    }),
    "C:\\Users\\me\\file.txt",
  );
  assert.equal(
    normalizeAgentPath("~", "C:\\Work\\proj", {
      flavor: "windows",
      homeDir: "C:\\Users\\me",
    }),
    "C:\\Users\\me",
  );
  assert.equal(
    normalizeAgentPath("~\\file.txt", "C:\\Work\\proj", {
      flavor: "windows",
      homeDir: "C:\\Users\\me",
    }),
    "C:\\Users\\me\\file.txt",
  );
  assert.equal(
    normalizeAgentPath("~user/file.txt", "/work/proj", {
      flavor: "posix",
      homeDir: "/home/me",
    }),
    "/work/proj/~user/file.txt",
  );
});

test("translates Windows shell drive paths", () => {
  assert.equal(
    normalizeAgentPath("/c/Users/me/file.txt", "C:\\Work", { flavor: "windows" }),
    "C:\\Users\\me\\file.txt",
  );
  assert.equal(
    normalizeAgentPath("/mnt/c/Users/me/file.txt", "C:\\Work", { flavor: "windows" }),
    "C:\\Users\\me\\file.txt",
  );
  assert.equal(
    normalizeAgentPath("/cygdrive/d/data/file.txt", "C:\\Work", { flavor: "windows" }),
    "D:\\data\\file.txt",
  );
  assert.equal(
    normalizeAgentPath("/c", "C:\\Work", { flavor: "windows" }),
    "C:\\",
  );
});

test("maps Git Bash /tmp paths to the configured temp directory on Windows", () => {
  const tmpDir = "C:\\Users\\me\\AppData\\Local\\Temp";
  const options = { flavor: "windows" as const, tmpDir };
  assert.equal(normalizeAgentPath("/tmp", "C:\\Work", options), tmpDir);
  assert.equal(
    normalizeAgentPath("/tmp/work/file.txt", "C:\\Work", options),
    "C:\\Users\\me\\AppData\\Local\\Temp\\work\\file.txt",
  );
  assert.equal(
    normalizeAgentPath("/tmpfoo/file.txt", "C:\\Work", options),
    "C:\\tmpfoo\\file.txt",
  );
  assert.equal(
    normalizeAgentPath("/tmp/file.txt", "C:\\Work", { flavor: "posix" }),
    "/tmp/file.txt",
  );
});

test("converts file URLs and strips trailing separators", () => {
  const target = path.resolve(os.tmpdir(), "pi-mxc file.txt");
  assert.equal(
    normalizeAgentPath(pathToFileURL(target).href, os.tmpdir(), {
      flavor: currentPathFlavor(),
    }),
    target,
  );
  assert.equal(
    normalizeAgentPath("C:/Work/proj/../proj/sub/", "C:\\", { flavor: "windows" }),
    "C:\\Work\\proj\\sub",
  );
});

test("resolveRealPath canonicalizes existing paths and nearest existing ancestors", async () => {
  const base = fs.realpathSync(makeTempDir("pi-mxc-resolver-"));
  try {
    const realDir = path.join(base, "real");
    const linkDir = path.join(base, "link");
    fs.mkdirSync(realDir);
    fs.writeFileSync(path.join(realDir, "existing.txt"), "x");
    fs.symlinkSync(realDir, linkDir, stillWindows() ? "junction" : "dir");

    assert.equal(
      await resolveRealPath(path.join(realDir, "existing.txt")),
      path.join(realDir, "existing.txt"),
    );
    assert.equal(
      await resolveAgentPath(path.join(linkDir, "existing.txt"), base),
      path.join(realDir, "existing.txt"),
    );
    assert.equal(
      await resolveAgentPath(path.join(linkDir, "new.txt"), base),
      path.join(realDir, "new.txt"),
    );
    assert.equal(
      await resolveAgentPath(path.join(linkDir, "a", "b", "new.txt"), base),
      path.join(realDir, "a", "b", "new.txt"),
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("resolveAgentPath canonicalizes symlinks after normalizing the input", async () => {
  const base = fs.realpathSync(makeTempDir("pi-mxc-resolver-"));
  try {
    const realHome = path.join(base, "home");
    const linkHome = path.join(base, "home-link");
    fs.mkdirSync(realHome);
    fs.symlinkSync(realHome, linkHome, stillWindows() ? "junction" : "dir");

    assert.equal(
      await resolveAgentPath("~/new.txt", base, {
        flavor: currentPathFlavor(),
        homeDir: linkHome,
      }),
      path.join(realHome, "new.txt"),
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("resolved real paths are consistent with access policy queries", async () => {
  const base = fs.realpathSync(makeTempDir("pi-mxc-resolver-"));
  try {
    const project = path.join(base, "project");
    const outside = path.join(base, "outside");
    const tmp = path.join(base, "tmp");
    const escape = path.join(project, "escape");
    fs.mkdirSync(project);
    fs.mkdirSync(outside);
    fs.mkdirSync(tmp);
    fs.symlinkSync(outside, escape, stillWindows() ? "junction" : "dir");

    const workspace = createWorkspace({
      projectRoot: project,
      tmpDir: tmp,
      flavor: currentPathFlavor(),
    });
    const policy = createAccessPolicy(workspace, []);

    const insideTarget = await resolveAgentPath("new.txt", project);
    assert.deepEqual(policy.checkWritable(insideTarget), {
      allowed: true,
      coveredBy: project,
    });

    const tempTarget = await resolveAgentPath(
      stillWindows() ? "/tmp/new.txt" : path.join(tmp, "new.txt"),
      project,
      {
        flavor: currentPathFlavor(),
        tmpDir: tmp,
      },
    );
    assert.deepEqual(policy.checkWritable(tempTarget), {
      allowed: true,
      coveredBy: tmp,
    });

    const escapedTarget = await resolveAgentPath(path.join(escape, "new.txt"), project);
    assert.deepEqual(policy.checkWritable(escapedTarget), {
      allowed: false,
      reason: "outside_writable_roots",
    });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("resolveAgentPath fails closed on dangling symlinks", async () => {
  const base = fs.realpathSync(makeTempDir("pi-mxc-resolver-"));
  try {
    const link = path.join(base, "dangling");
    fs.symlinkSync(
      path.join(base, "missing-target"),
      link,
      stillWindows() ? "junction" : "dir",
    );
    await assert.rejects(resolveAgentPath(link, base), /symlink/i);
    await assert.rejects(resolveAgentPath(path.join(link, "child.txt"), base), /symlink/i);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

function stillWindows(): boolean {
  return windowsOnly;
}
