import assert from "node:assert/strict";
import test from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { createApprovalFn } from "../src/approval.ts";

type Choice = "allow" | "deny" | "cancel";

function fakeContext(options: {
  hasUI?: boolean;
  mode?: "tui" | "rpc" | "print" | "json";
  choice?: Choice;
  note?: string;
} = {}) {
  let customCalls = 0;
  const ctx = {
    hasUI: options.hasUI ?? true,
    mode: options.mode ?? "tui",
    ui: {
      async custom() {
        customCalls += 1;
        const choice = options.choice ?? "allow";
        if (choice === "allow" || choice === "deny") {
          return {
            kind: "choice",
            value: choice,
            index: choice === "allow" ? 0 : 1,
            ...(options.note !== undefined ? { annotation: options.note } : {}),
          };
        }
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

test("approval maps select outcomes to decisions", async () => {
  const allow = createApprovalFn(fakeContext({ choice: "allow", note: "just this once" }).ctx);
  assert.ok(allow);
  assert.deepEqual(await allow({ title: "Allow?", message: "details" }), {
    approved: true,
    note: "just this once",
  });

  const deny = createApprovalFn(fakeContext({ choice: "deny", note: "not now" }).ctx);
  assert.ok(deny);
  assert.deepEqual(await deny({ title: "Allow?", message: "details" }), {
    approved: false,
    note: "not now",
  });

  const cancel = createApprovalFn(fakeContext({ choice: "cancel" }).ctx);
  assert.ok(cancel);
  assert.deepEqual(await cancel({ title: "Allow?", message: "details" }), {
    approved: false,
  });
});

test("approval renders the custom message, choices, and Tab note input", async () => {
  initTheme("dark", false);
  let initialRender = "";
  let annotateRender = "";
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
          const keybindings = {
            matches: (data: string, action: string) =>
              action === "tui.input.tab" && data === "\t",
          };
          const dialog = factory(tui, theme, keybindings, resolve);
          initialRender = dialog.render(80).join("\n");
          dialog.handleInput("\t");
          annotateRender = dialog.render(80).join("\n");
          resolve({
            kind: "choice",
            value: "deny",
            index: 1,
            annotation: "keep the current path",
          });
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
  assert.deepEqual(result, { approved: false, note: "keep the current path" });

  assert.match(initialRender, /Allow write access/);
  assert.match(initialRender, /first line/);
  assert.match(initialRender, /second line/);
  assert.match(initialRender, /Allow/);
  assert.match(initialRender, /Deny/);
  assert.match(initialRender, /note/i);
  assert.match(annotateRender, /note on/);
});

test("aborted signal fails closed without opening the dialog", async () => {
  const controller = new AbortController();
  controller.abort();
  const { ctx, calls } = fakeContext({ choice: "allow" });
  const approve = createApprovalFn(ctx, controller.signal);
  assert.ok(approve);
  assert.deepEqual(await approve({ title: "Allow?", message: "details" }), {
    approved: false,
  });
  assert.equal(calls(), 0);
});
