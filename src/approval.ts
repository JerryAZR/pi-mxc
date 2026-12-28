import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { AnsiLines, select, type SelectItem } from "pi-widgets";

export interface ApprovalRequest {
  title: string;
  message: string;
}

export type ApprovalFn = (request: ApprovalRequest) => Promise<boolean>;

type ApprovalContext = Pick<ExtensionContext, "hasUI" | "mode" | "ui">;

const APPROVAL_ITEMS: readonly SelectItem<"allow" | "deny">[] = [
  { value: "allow", label: "Allow" },
  { value: "deny", label: "Deny", tone: "danger" },
];

/**
 * Build a pi-widgets TUI approval prompt. Returns undefined when approval UI is
 * unavailable (non-TUI modes or no UI), so callers fail closed.
 */
export function createApprovalFn(
  ctx: ApprovalContext,
  signal?: AbortSignal,
): ApprovalFn | undefined {
  if (!ctx.hasUI || ctx.mode !== "tui") return undefined;

  return async (request) => {
    const result = await select(ctx.ui, request.title, APPROVAL_ITEMS, {
      body: new AnsiLines({ lines: () => request.message.split("\n") }),
      initialValue: "deny",
      ...(signal !== undefined ? { signal } : {}),
    });
    return result.kind === "choice" && result.value === "allow";
  };
}
