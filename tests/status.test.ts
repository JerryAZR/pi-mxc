import assert from "node:assert/strict";
import test from "node:test";
import {
  createStatusController,
  PI_MXC_STATUS_KEY,
  setNetworkDegraded,
} from "../src/status.ts";

const PI_THEME_KEY = Symbol.for("@earendil-works/pi-coding-agent:theme");
const PI_THEME_KEY_OLD = Symbol.for("@mariozechner/pi-coding-agent:theme");

function withPiTheme<T>(theme: unknown, fn: () => T): T {
  const previous = Reflect.get(globalThis, PI_THEME_KEY);
  const previousOld = Reflect.get(globalThis, PI_THEME_KEY_OLD);
  Reflect.set(globalThis, PI_THEME_KEY, theme);
  Reflect.set(globalThis, PI_THEME_KEY_OLD, theme);
  try {
    return fn();
  } finally {
    if (previous === undefined) {
      Reflect.deleteProperty(globalThis, PI_THEME_KEY);
    } else {
      Reflect.set(globalThis, PI_THEME_KEY, previous);
    }
    if (previousOld === undefined) {
      Reflect.deleteProperty(globalThis, PI_THEME_KEY_OLD);
    } else {
      Reflect.set(globalThis, PI_THEME_KEY_OLD, previousOld);
    }
  }
}

function warning(text: string): string {
  return `\x1b[33m⚠  ${text}\x1b[39m`;
}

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

test("status controller renders one warning-formatted issue by priority", () => {
  const controller = createStatusController();
  const { ui, statuses } = fakeUi();
  controller.bind(ui);

  controller.setIssue("config", "config problem");
  assert.deepEqual(statuses.at(-1), [
    PI_MXC_STATUS_KEY,
    warning("config problem"),
  ]);

  controller.setIssue("sandbox", "sandbox problem");
  assert.deepEqual(statuses.at(-1), [
    PI_MXC_STATUS_KEY,
    warning("sandbox problem"),
  ]);

  controller.setIssue("availability", "availability problem");
  assert.deepEqual(statuses.at(-1), [
    PI_MXC_STATUS_KEY,
    warning("availability problem"),
  ]);

  controller.clearIssue("availability");
  assert.deepEqual(statuses.at(-1), [
    PI_MXC_STATUS_KEY,
    warning("sandbox problem"),
  ]);

  controller.clearIssue("sandbox");
  assert.deepEqual(statuses.at(-1), [
    PI_MXC_STATUS_KEY,
    warning("config problem"),
  ]);

  controller.clearIssue("config");
  assert.deepEqual(statuses.at(-1), [PI_MXC_STATUS_KEY, undefined]);

  controller.setIssue("network", "network problem");
  assert.deepEqual(statuses.at(-1), [
    PI_MXC_STATUS_KEY,
    warning("network problem"),
  ]);
  controller.setIssue("config", "config problem");
  assert.deepEqual(statuses.at(-1), [
    PI_MXC_STATUS_KEY,
    warning("config problem"),
  ]);
  controller.clearIssue("config");
  assert.deepEqual(statuses.at(-1), [
    PI_MXC_STATUS_KEY,
    warning("network problem"),
  ]);
  controller.clearIssue("network");
  assert.deepEqual(statuses.at(-1), [PI_MXC_STATUS_KEY, undefined]);
});

test("status warnings use the active pi warning color when available", () => {
  const fakeTheme = {
    fg(token: string, text: string): string {
      return token === "warning" ? `\x1b[38;5;11m${text}\x1b[39m` : text;
    },
  };
  const controller = createStatusController();
  const { ui, statuses } = fakeUi();

  withPiTheme(fakeTheme, () => {
    controller.bind(ui);
    controller.setIssue("config", "config problem");
    assert.deepEqual(statuses.at(-1), [
      PI_MXC_STATUS_KEY,
      "\x1b[38;5;11m⚠  config problem\x1b[39m",
    ]);
  });
});

test("status controller clears all issues on session reset and detaches on shutdown", () => {
  const controller = createStatusController();
  const { ui, statuses } = fakeUi();
  controller.bind(ui);
  controller.setIssue("config", "config problem");
  assert.deepEqual(statuses.at(-1), [
    PI_MXC_STATUS_KEY,
    warning("config problem"),
  ]);

  controller.clearAll();
  assert.deepEqual(statuses.at(-1), [PI_MXC_STATUS_KEY, undefined]);

  controller.setIssue("sandbox", "sandbox problem");
  const beforeUnbind = statuses.length;
  controller.unbind();
  controller.setIssue("config", "late problem");
  assert.equal(statuses.length, beforeUnbind);
});

test("setNetworkDegraded sets and clears the network status", () => {
  const controller = createStatusController();
  const { ui, statuses } = fakeUi();
  controller.bind(ui);

  setNetworkDegraded(controller, true);
  assert.match(statuses.at(-1)?.[1] ?? "", /slirp4netns/);
  setNetworkDegraded(controller, false);
  assert.deepEqual(statuses.at(-1), [PI_MXC_STATUS_KEY, undefined]);
});
