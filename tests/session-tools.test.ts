import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { registerSessionTools, windowsActiveTools } from "../src/session-tools.ts";
import { createStatusController, PI_MXC_STATUS_KEY } from "../src/status.ts";
import { detectMxcSupport } from "../src/support.ts";

test("detectMxcSupport gates Windows by Node version and ProcessContainer", async () => {
  const supportedProbe = () => ({
    isSupported: true,
    availableMethods: ["processcontainer"],
  });
  for (const version of ["24.0.0", "24.20.9", "25.0.0", "26.7.9", "not-a-version"]) {
    const result = await detectMxcSupport("win32", version, {
      getPlatformSupport: () => {
        throw new Error("probe should not run for rejected Node versions");
      },
    });
    assert.equal(result.supported, false);
    assert.match(result.reason ?? "", /Node\.js/);
  }
  for (const version of ["24.21.0", "24.22.3", "26.8.0", "27.0.0"]) {
    const result = await detectMxcSupport("win32", version, {
      getPlatformSupport: supportedProbe,
    });
    assert.deepEqual(result, { supported: true });
  }

  const unavailable = await detectMxcSupport("win32", "24.22.3", {
    getPlatformSupport: () => ({
      isSupported: false,
      reason: "PSEC missing",
      availableMethods: [],
    }),
  });
  assert.equal(unavailable.supported, false);
  assert.match(unavailable.reason ?? "", /PSEC missing/);

  const missingBackend = await detectMxcSupport("win32", "24.22.3", {
    getPlatformSupport: () => ({
      isSupported: true,
      availableMethods: ["bubblewrap"],
    }),
  });
  assert.equal(missingBackend.supported, false);
  assert.match(missingBackend.reason ?? "", /ProcessContainer/);
});

test("detectMxcSupport gates Linux by Bubblewrap", async () => {
  const bubblewrapProbe = () => ({
    isSupported: true,
    availableMethods: ["bubblewrap"],
  });
  const supported = await detectMxcSupport("linux", "24.0.0", {
    getPlatformSupport: bubblewrapProbe,
  });
  assert.deepEqual(supported, { supported: true });

  const unavailable = await detectMxcSupport("linux", "24.0.0", {
    getPlatformSupport: () => ({
      isSupported: false,
      reason: "Neither LXC nor Bubblewrap is available on this system",
      availableMethods: [],
    }),
  });
  assert.equal(unavailable.supported, false);
  assert.match(unavailable.reason ?? "", /Neither LXC nor Bubblewrap/);

  const missingBackend = await detectMxcSupport("linux", "24.0.0", {
    getPlatformSupport: () => ({
      isSupported: true,
      availableMethods: ["lxc"],
    }),
  });
  assert.equal(missingBackend.supported, false);
  assert.match(missingBackend.reason ?? "", /Bubblewrap/);
});

test("detectMxcSupport reports unimplemented platforms without probing MXC", async () => {
  const result = await detectMxcSupport("darwin", "24.22.3", {
    getPlatformSupport: () => {
      throw new Error("probe should not run on unimplemented platforms");
    },
  });
  assert.equal(result.supported, false);
  assert.match(result.reason ?? "", /not implemented/);
});

test("windowsActiveTools disables bash and enables powershell", () => {
  assert.deepEqual(
    windowsActiveTools(["read", "bash", "edit", "write"]),
    ["read", "edit", "write", "powershell"],
  );
  assert.deepEqual(
    windowsActiveTools(["read", "powershell", "edit"]),
    ["read", "powershell", "edit"],
  );
  assert.deepEqual(windowsActiveTools(["bash"]), ["powershell"]);
  assert.deepEqual(windowsActiveTools([]), []);
});

function makeFakePi(initialActive: string[], settings: Record<string, unknown> = {}) {
  const handlers = new Map<string, Function[]>();
  const tools: any[] = [];
  let active = [...initialActive];
  const pi = {
    registerTool(tool: any) {
      tools.push(tool);
    },
    on(event: string, handler: Function) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    getActiveTools() {
      return [...active];
    },
    getSettings() {
      return settings;
    },
    setActiveTools(names: string[]) {
      active = [...names];
    },
  } as unknown as ExtensionAPI;
  return {
    pi,
    tools,
    getActive: () => active,
    emitSessionStart: async (ctx: Partial<ExtensionContext>) => {
      for (const handler of handlers.get("session_start") ?? []) {
        await handler({ type: "session_start", reason: "startup" }, ctx);
      }
    },
    emitSessionShutdown: async (ctx: Partial<ExtensionContext>) => {
      for (const handler of handlers.get("session_shutdown") ?? []) {
        await handler({ type: "session_shutdown", reason: "reload" }, ctx);
      }
    },
  };
}

function makeFakeContext() {
  const statuses: Array<[string, string | undefined]> = [];
  const ctx = {
    cwd: path.join(os.tmpdir(), "pi-mxc-session-test"),
    ui: {
      setStatus(key: string, text: string | undefined) {
        statuses.push([key, text]);
      },
    },
  } as unknown as ExtensionContext;
  return { ctx, statuses };
}

test("session_start registers sandboxed powershell and disables bash on supported Windows", async () => {
  const fake = makeFakePi(["read", "bash", "edit", "write"]);
  const { ctx, statuses } = makeFakeContext();

  registerSessionTools(fake.pi, {
    platform: "win32",
    detectSupport: async () => ({ supported: true }),
    status: createStatusController(),
  });
  await fake.emitSessionStart(ctx);

  assert.equal(fake.tools.length, 1);
  assert.equal(fake.tools[0].name, "powershell");
  assert.equal(fake.tools[0].defaultActive, false);
  assert.equal(
    fake.tools[0].description,
    "Execute a PowerShell command in the current working directory.",
  );
  assert.equal(fake.tools[0].promptGuidelines, undefined);
  assert.equal(fake.tools[0].promptSnippet, "Execute PowerShell commands");
  assert.deepEqual(fake.getActive(), ["read", "edit", "write", "powershell"]);
  assert.deepEqual(statuses, [[PI_MXC_STATUS_KEY, undefined]]);
});

test("session_start leaves tools unchanged and warns when MXC is unsupported", async () => {
  const fake = makeFakePi(["read", "bash", "edit", "write"]);
  const { ctx, statuses } = makeFakeContext();

  registerSessionTools(fake.pi, {
    platform: "win32",
    detectSupport: async () => ({ supported: false, reason: "PSEC missing" }),
    createPowerShellOperations: () => {
      throw new Error("should not load operations");
    },
    status: createStatusController(),
  });
  await fake.emitSessionStart(ctx);

  assert.equal(fake.tools.length, 0);
  assert.deepEqual(fake.getActive(), ["read", "bash", "edit", "write"]);
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0]?.[0], PI_MXC_STATUS_KEY);
  assert.match(statuses[0]?.[1] ?? "", /PSEC missing/);
  assert.match(statuses[0]?.[1] ?? "", /not sandboxed/);
});

test("session_shutdown detaches the shared status controller", async () => {
  const status = createStatusController();
  const fake = makeFakePi(["read", "bash", "edit", "write"]);
  const { ctx, statuses } = makeFakeContext();

  registerSessionTools(fake.pi, {
    platform: "win32",
    detectSupport: async () => ({ supported: false, reason: "PSEC missing" }),
    status,
  });
  await fake.emitSessionStart(ctx);
  assert.equal(statuses.length, 1);

  await fake.emitSessionShutdown(ctx);
  const countAfterShutdown = statuses.length;
  status.setIssue("config", "late issue");
  status.clearAll();
  assert.equal(statuses.length, countAfterShutdown);
});

test("session_start overrides bash with the MXC sandbox on supported Linux", async () => {
  const fake = makeFakePi(["read", "bash", "edit", "write"]);
  const { ctx, statuses } = makeFakeContext();
  let created = 0;

  registerSessionTools(fake.pi, {
    platform: "linux",
    detectSupport: async () => ({ supported: true }),
    probeLinuxShell: async () => ({ supported: true, networkSupport: "supported" }),
    createBashOperations: () => {
      created += 1;
      return {
        exec: async () => ({ exitCode: 0 }),
      };
    },
    status: createStatusController(),
  });
  await fake.emitSessionStart(ctx);

  assert.equal(created, 1);
  assert.equal(fake.tools.length, 1);
  assert.equal(fake.tools[0].name, "bash");
  assert.equal(fake.tools[0].defaultActive, false);
  assert.equal(fake.tools[0].promptSnippet, "Execute bash commands (ls, grep, find, etc.)");
  assert.deepEqual(fake.getActive(), ["read", "bash", "edit", "write"]);
  assert.deepEqual(statuses, [[PI_MXC_STATUS_KEY, undefined]]);
});

test("session_start reports Linux network degradation while keeping the shell sandbox", async () => {
  const fake = makeFakePi(["read", "bash", "edit", "write"]);
  const { ctx, statuses } = makeFakeContext();

  registerSessionTools(fake.pi, {
    platform: "linux",
    detectSupport: async () => ({ supported: true }),
    probeLinuxShell: async () => ({ supported: true, networkSupport: "unknown" }),
    createBashOperations: () => ({
      exec: async () => ({ exitCode: 0 }),
    }),
    status: createStatusController(),
  });
  await fake.emitSessionStart(ctx);

  assert.equal(fake.tools.length, 1);
  assert.equal(fake.tools[0].name, "bash");
  assert.match(statuses.at(-1)?.[1] ?? "", /slirp4netns/);
  assert.match(statuses.at(-1)?.[1] ?? "", /network access is disabled/);
});

test("session_start warns and leaves tools unchanged when Linux MXC is unsupported", async () => {
  const fake = makeFakePi(["read", "bash", "edit", "write"]);
  const { ctx, statuses } = makeFakeContext();

  registerSessionTools(fake.pi, {
    platform: "linux",
    detectSupport: async () => ({ supported: false, reason: "Bubblewrap missing" }),
    status: createStatusController(),
  });
  await fake.emitSessionStart(ctx);

  assert.equal(fake.tools.length, 0);
  assert.deepEqual(fake.getActive(), ["read", "bash", "edit", "write"]);
  assert.equal(statuses.length, 1);
  assert.match(statuses[0]?.[1] ?? "", /Bubblewrap missing/);
  assert.match(statuses[0]?.[1] ?? "", /not sandboxed/);
});

test("session_start forwards shell settings to the Linux bash tool", async () => {
  const fake = makeFakePi(["read", "bash", "edit", "write"], {
    shellPath: "/bin/bash",
    shellCommandPrefix: "export PI_MXC_PREFIX=1",
  });
  const { ctx } = makeFakeContext();
  const commands: string[] = [];

  registerSessionTools(fake.pi, {
    platform: "linux",
    detectSupport: async () => ({ supported: true }),
    probeLinuxShell: async () => ({ supported: true, networkSupport: "unknown" }),
    createBashOperations: () => ({
      exec: async (command) => {
        commands.push(command);
        return { exitCode: 0 };
      },
    }),
    status: createStatusController(),
  });
  await fake.emitSessionStart(ctx);
  await fake.tools[0].execute("call-1", { command: "echo hi" }, undefined, undefined, undefined);

  assert.deepEqual(commands, ["export PI_MXC_PREFIX=1\necho hi"]);
});

test("session_start leaves tools unchanged when the Linux shell probe fails", async () => {
  const fake = makeFakePi(["read", "bash", "edit", "write"]);
  const { ctx, statuses } = makeFakeContext();

  registerSessionTools(fake.pi, {
    platform: "linux",
    detectSupport: async () => ({ supported: true }),
    probeLinuxShell: async () => ({
      supported: false,
      reason: "probe launch failed",
      networkSupport: "unknown",
    }),
    createBashOperations: () => {
      throw new Error("should not create operations");
    },
    status: createStatusController(),
  });
  await fake.emitSessionStart(ctx);

  assert.equal(fake.tools.length, 0);
  assert.deepEqual(fake.getActive(), ["read", "bash", "edit", "write"]);
  assert.match(statuses.at(-1)?.[1] ?? "", /probe launch failed/);
  assert.match(statuses.at(-1)?.[1] ?? "", /not sandboxed/);
});

test("session_start reports a cached network probe failure", async () => {
  const fake = makeFakePi(["read", "bash", "edit", "write"]);
  const { ctx, statuses } = makeFakeContext();

  registerSessionTools(fake.pi, {
    platform: "linux",
    detectSupport: async () => ({ supported: true }),
    probeLinuxShell: async () => ({ supported: true, networkSupport: "unsupported" }),
    status: createStatusController(),
  });
  await fake.emitSessionStart(ctx);

  assert.equal(fake.tools.length, 1);
  assert.match(statuses.at(-1)?.[1] ?? "", /network access is disabled/);
});
