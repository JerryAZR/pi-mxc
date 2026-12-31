export const PI_MXC_STATUS_KEY = "pi-mxc";

const PI_THEME_KEYS = [
  Symbol.for("@earendil-works/pi-coding-agent:theme"),
  Symbol.for("@mariozechner/pi-coding-agent:theme"),
] as const;

interface WarningTheme {
  fg(token: "warning", text: string): string;
}

function activePiTheme(): WarningTheme | undefined {
  for (const key of PI_THEME_KEYS) {
    const candidate: unknown = Reflect.get(globalThis, key);
    if (
      typeof candidate === "object" &&
      candidate !== null &&
      typeof (candidate as WarningTheme).fg === "function"
    ) {
      return candidate as WarningTheme;
    }
  }
  return undefined;
}

function formatWarningStatus(text: string): string {
  const content = `⚠  ${text}`;
  const theme = activePiTheme();
  if (theme !== undefined) {
    try {
      return theme.fg("warning", content);
    } catch {
      // Fall back to standard ANSI yellow if the host theme is unavailable.
    }
  }
  return `\x1b[33m${content}\x1b[39m`;
}

export type StatusSource = "availability" | "sandbox" | "config" | "network";

const NETWORK_DISABLED_MESSAGE =
  "shell network access is disabled in the sandbox (slirp4netns unavailable or network startup failed)";

const STATUS_PRIORITY: readonly StatusSource[] = [
  "availability",
  "sandbox",
  "config",
  "network",
];

export interface StatusUi {
  setStatus(key: string, text: string | undefined): void;
}

export interface StatusWriter {
  setIssue(source: StatusSource, message: string): void;
  clearIssue(source: StatusSource): void;
}

export interface StatusController extends StatusWriter {
  bind(ui: StatusUi): void;
  unbind(): void;
  clearAll(): void;
}

/** Publish or clear the Linux network-degradation footer warning. */
export function setNetworkDegraded(
  status: StatusWriter,
  degraded: boolean,
): void {
  if (degraded) status.setIssue("network", NETWORK_DISABLED_MESSAGE);
  else status.clearIssue("network");
}

/**
 * Session-scoped footer status model. Producers report named issues; this
 * controller decides which one is shown and clears it when resolved.
 */
export function createStatusController(): StatusController {
  const issues = new Map<StatusSource, string>();
  let ui: StatusUi | undefined;

  const render = (): void => {
    if (ui === undefined) return;
    const source = STATUS_PRIORITY.find((candidate) => issues.has(candidate));
    ui.setStatus(
      PI_MXC_STATUS_KEY,
      source === undefined
        ? undefined
        : formatWarningStatus(issues.get(source)!),
    );
  };

  return {
    bind(nextUi) {
      ui = nextUi;
      issues.clear();
    },
    unbind() {
      ui = undefined;
      issues.clear();
    },
    clearAll() {
      issues.clear();
      render();
    },
    setIssue(source, message) {
      issues.set(source, message);
      render();
    },
    clearIssue(source) {
      if (issues.delete(source)) render();
    },
  };
}
