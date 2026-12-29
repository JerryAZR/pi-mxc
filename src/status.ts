export const PI_MXC_STATUS_KEY = "pi-mxc";

export type StatusSource = "availability" | "sandbox" | "config";

const STATUS_PRIORITY: readonly StatusSource[] = [
  "availability",
  "sandbox",
  "config",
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
      source === undefined ? undefined : issues.get(source),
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
