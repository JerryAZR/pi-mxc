import assert from "node:assert/strict";
import test from "node:test";
import {
  createStatusController,
  PI_MXC_STATUS_KEY,
} from "../src/status.ts";

function fakeUi() {
  const statuses: Array<[string, string | undefined]> = [];
  return {
    ui: {
      setStatus(key: string, text: string | undefined) {
        statuses.push([key, text]);
      },
    },
    statuses,
  };
}

test("status controller renders one issue by priority", () => {
  const controller = createStatusController();
  const { ui, statuses } = fakeUi();
  controller.bind(ui);

  controller.setIssue("config", "config problem");
  assert.deepEqual(statuses.at(-1), [PI_MXC_STATUS_KEY, "config problem"]);

  controller.setIssue("sandbox", "sandbox problem");
  assert.deepEqual(statuses.at(-1), [PI_MXC_STATUS_KEY, "sandbox problem"]);

  controller.setIssue("availability", "availability problem");
  assert.deepEqual(statuses.at(-1), [PI_MXC_STATUS_KEY, "availability problem"]);

  controller.clearIssue("availability");
  assert.deepEqual(statuses.at(-1), [PI_MXC_STATUS_KEY, "sandbox problem"]);

  controller.clearIssue("sandbox");
  assert.deepEqual(statuses.at(-1), [PI_MXC_STATUS_KEY, "config problem"]);

  controller.clearIssue("config");
  assert.deepEqual(statuses.at(-1), [PI_MXC_STATUS_KEY, undefined]);
});

test("status controller clears all issues on session reset and detaches on shutdown", () => {
  const controller = createStatusController();
  const { ui, statuses } = fakeUi();
  controller.bind(ui);
  controller.setIssue("config", "config problem");

  controller.clearAll();
  assert.deepEqual(statuses.at(-1), [PI_MXC_STATUS_KEY, undefined]);

  controller.setIssue("sandbox", "sandbox problem");
  const beforeUnbind = statuses.length;
  controller.unbind();
  controller.setIssue("config", "late problem");
  assert.equal(statuses.length, beforeUnbind);
});
