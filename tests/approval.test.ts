import assert from "node:assert/strict";
import test from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { createApprovalFn } from "../src/approval.ts";

type Choice = "allow" | "deny" | "cancel";

function fakeContext(options: {
  hasUI?: boolean;
  mode?: "tui" | "rpc" | "print" | "json";
  choice?: Choice;
} = {}) {
  let customCalls = 0;
  const ctx = {
    hasUI: options.hasUI ?? true,
    mode: options.mode ?? "tui",
    ui: {
      async custom() {
        customCalls += 1;
        const choice = options.choice ?? "allow";
        if (choice === "allow") return { kind: "choice", value: "allow", index: 0 };
        if (choice === "deny") return { kind: "choice", value: "deny", index: 1 };
        return { kind: "cancel" };
      },
    },
  };
  return { ctx: ctx as any, calls: () => customCalls };
}

test("approval is unavailable outside TUI mode or without UI", () => {
  assert.equal(createApprovalFn(fakeContext({ mode: "rpc" }).ctx), undefined);
  assert.equal(createApprovalFn(fakeContext({ mode: "print" }).ctx), undefined);
  assert.equal(createApprovalFn(fakeContext({ mode: "json" }).ctx), undefined);
  assert.equal(createApprovalFn(fakeContext({ hasUI: false }).ctx), undefined);
});

test("approval maps select outcomes to booleans", async () => {
  const allow = createApprovalFn(fakeContext({ choice: "allow" }).ctx);
  assert.ok(allow);
  assert.equal(await allow({ title: "Allow?", message: "details" }), true);

  const deny = createApprovalFn(fakeContext({ choice: "deny" }).ctx);
  assert.ok(deny);
  assert.equal(await deny({ title: "Allow?", message: "details" }), false);

  const cancel = createApprovalFn(fakeContext({ choice: "cancel" }).ctx);
  assert.ok(cancel);
  assert.equal(await cancel({ title: "Allow?", message: "details" }), false);
});

test("approval renders the custom message and choices in the dialog", async () => {
  initTheme("dark", false);
  let rendered = "";
  const ctx = {
    hasUI: true,
    mode: "tui",
    ui: {
      custom(factory: any) {
        return new Promise((resolve) => {
          const tui = { requestRender() {} };
          const theme = {
            fg: (_color: string, text: string) => text,
            bold: (text: string) => text,
          };
          const keybindings = { matches: () => false };
          const dialog = factory(tui, theme, keybindings, resolve);
          rendered = dialog.render(80).join("\n");
          resolve({ kind: "choice", value: "deny", index: 1 });
        });
      },
    },
  };
  const approve = createApprovalFn(ctx as any);
  assert.ok(approve);
  const result = await approve({
    title: "Allow write access?",
    message: "first line\nsecond line",
  });
  assert.equal(result, false);
  assert.match(rendered, /Allow write access/);
  assert.match(rendered, /first line/);
  assert.match(rendered, /second line/);
  assert.match(rendered, /Allow/);
  assert.match(rendered, /Deny/);
});

test("aborted signal fails closed without opening the dialog", async () => {
  const controller = new AbortController();
  controller.abort();
  const { ctx, calls } = fakeContext({ choice: "allow" });
  const approve = createApprovalFn(ctx, controller.signal);
  assert.ok(approve);
  assert.equal(await approve({ title: "Allow?", message: "details" }), false);
  assert.equal(calls(), 0);
});
