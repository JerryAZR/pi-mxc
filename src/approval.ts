import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { AnsiLines, select, type SelectItem } from "pi-widgets";

export interface ApprovalRequest {
  title: string;
  message: string;
}

export interface ApprovalDecision {
  approved: boolean;
  note?: string;
}

export type ApprovalFn = (request: ApprovalRequest) => Promise<ApprovalDecision>;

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
      annotate: true,
      body: new AnsiLines({ lines: () => request.message.split("\n") }),
      initialValue: "deny",
      ...(signal !== undefined ? { signal } : {}),
    });
    if (result.kind !== "choice") return { approved: false };
    return {
      approved: result.value === "allow",
      ...(result.annotation !== undefined ? { note: result.annotation } : {}),
    };
  };
}
