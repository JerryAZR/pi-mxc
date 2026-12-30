import assert from "node:assert/strict";
import test from "node:test";
import extension from "../index.ts";

test("extension registers the permission tools and write/edit guard", () => {
  const registered: unknown[] = [];
  const handlers = new Map<string, Function[]>();
  const pi = {
    registerTool(tool: unknown) {
      registered.push(tool);
    },
    on(event: string, handler: Function) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
  } as any;

  extension(pi);

  assert.deepEqual(
    registered.map((tool) => (tool as { name?: string }).name),
    ["request_write_access", "revoke_write_access"],
  );
  assert.equal(handlers.get("tool_call")?.length, 1);
  assert.equal(handlers.get("session_start")?.length, 1);
  assert.equal(handlers.get("session_shutdown")?.length, 1);
});
