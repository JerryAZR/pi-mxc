import assert from "node:assert/strict";
import test from "node:test";
import extension from "../index.ts";

test("extension registers the edit_permissions tool", () => {
  const registered: unknown[] = [];
  const pi = {
    registerTool(tool: unknown) {
      registered.push(tool);
    },
  } as any;

  extension(pi);

  assert.equal(registered.length, 1);
  assert.equal((registered[0] as { name?: string }).name, "edit_permissions");
});
