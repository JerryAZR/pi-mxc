import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ExtensionAPI, ExtensionContext, PowerShellOperations } from "@earendil-works/pi-coding-agent";
import {
  PI_MXC_STATUS_KEY,
  registerSessionTools,
  windowsActiveTools,
} from "../src/session-tools.ts";
import { supportsWindowsNativeStdio } from "../src/support.ts";

test("supportsWindowsNativeStdio matches MXC's Windows Node range", () => {
  assert.equal(supportsWindowsNativeStdio("24.20.9"), false);
  assert.equal(supportsWindowsNativeStdio("24.21.0"), true);
  assert.equal(supportsWindowsNativeStdio("24.22.3"), true);
  assert.equal(supportsWindowsNativeStdio("25.0.0"), false);
  assert.equal(supportsWindowsNativeStdio("26.7.9"), false);
  assert.equal(supportsWindowsNativeStdio("26.8.0"), true);
  assert.equal(supportsWindowsNativeStdio("27.0.0"), true);
  assert.equal(supportsWindowsNativeStdio("not-a-version"), false);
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

function makeFakePi(initialActive: string[]) {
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
  const operations: PowerShellOperations = {
    exec: async () => ({ exitCode: 0 }),
  };

  registerSessionTools(fake.pi, {
    platform: "win32",
    detectSupport: async () => ({ supported: true }),
    createPowerShellOperations: () => operations,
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
  });
  await fake.emitSessionStart(ctx);

  assert.equal(fake.tools.length, 0);
  assert.deepEqual(fake.getActive(), ["read", "bash", "edit", "write"]);
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0]?.[0], PI_MXC_STATUS_KEY);
  assert.match(statuses[0]?.[1] ?? "", /PSEC missing/);
  assert.match(statuses[0]?.[1] ?? "", /not sandboxed/);
});

test("session_start warns and leaves tools unchanged on non-Windows platforms", async () => {
  const fake = makeFakePi(["read", "bash", "edit", "write"]);
  const { ctx, statuses } = makeFakeContext();

  registerSessionTools(fake.pi, {
    platform: "linux",
    detectSupport: async () => {
      throw new Error("should not detect");
    },
  });
  await fake.emitSessionStart(ctx);

  assert.equal(fake.tools.length, 0);
  assert.deepEqual(fake.getActive(), ["read", "bash", "edit", "write"]);
  assert.equal(statuses.length, 1);
  assert.match(statuses[0]?.[1] ?? "", /not sandboxed/);
});
