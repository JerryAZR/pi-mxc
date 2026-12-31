import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createApprovalFn } from "./approval.ts";
import {
  requestWriteScopes,
  revokeWriteScopes,
  type ConfigErrorResult,
  type RequestWriteAccessOutcome,
  type RequestWriteAccessResult,
  type RevokeWriteAccessOutcome,
  type RevokeWriteAccessResult,
} from "./permissions.ts";
import { resolveProjectWorkspace } from "./workspace.ts";

export const REQUEST_WRITE_ACCESS_TOOL_NAME = "request_write_access";
export const REVOKE_WRITE_ACCESS_TOOL_NAME = "revoke_write_access";

const pathsSchema = Type.Array(Type.String(), {
  minItems: 1,
  description: "File or directory paths.",
});

const requestWriteAccessSchema = Type.Object({
  paths: pathsSchema,
  reason: Type.Optional(
    Type.String({
      description: "Shown to the user when requesting approval.",
    }),
  ),
});

const revokeWriteAccessSchema = Type.Object({
  paths: pathsSchema,
});

function formatConfigError(result: ConfigErrorResult): string {
  if (result.issues.length === 1) {
    const issue = result.issues[0]!;
    return `Config error: [${issue.code}] ${issue.message}`;
  }
  return [
    "Config error:",
    ...result.issues.map((issue) => `- [${issue.code}] ${issue.message}`),
  ].join("\n");
}

function formatRequestOutcome(outcome: RequestWriteAccessOutcome): string {
  switch (outcome.status) {
    case "granted": {
      if (outcome.coveredBy !== undefined) {
        return `- ${outcome.path}: granted (via ${outcome.coveredBy})`;
      }
      const superseded = outcome.supersededScopes?.length
        ? ` (supersedes ${outcome.supersededScopes.join(", ")})`
        : "";
      return `- ${outcome.path}: granted${superseded}`;
    }
    case "already_writable":
      return `- ${outcome.path}: already writable${
        outcome.coveredBy !== undefined ? ` (covered by ${outcome.coveredBy})` : ""
      }`;
    case "rejected":
      return `- ${outcome.path}: rejected (${outcome.reason ?? "unknown reason"})`;
    case "denied":
      return `- ${outcome.path}: denied (${outcome.reason ?? "unknown reason"})`;
  }
}

function formatRequestResult(result: RequestWriteAccessResult): string {
  if (!result.ok) return formatConfigError(result);
  const lines =
    result.outcomes.length === 0
      ? ["No paths processed."]
      : result.outcomes.map(formatRequestOutcome);
  if (result.approvalNote !== undefined) {
    lines.push(`User note: ${JSON.stringify(result.approvalNote)}`);
  }
  return lines.join("\n");
}

function requestResultIsError(result: RequestWriteAccessResult): boolean {
  if (!result.ok) return true;
  return result.outcomes.some(
    (outcome) => outcome.status === "rejected" || outcome.status === "denied",
  );
}

function formatRevokeOutcome(outcome: RevokeWriteAccessOutcome): string {
  const residual = outcome.remainingWritableRoots?.length
    ? `; still writable: ${outcome.remainingWritableRoots.join(", ")}`
    : "";
  switch (outcome.status) {
    case "revoked": {
      const removed = outcome.removedScopes?.length
        ? ` (removed ${outcome.removedScopes.join(", ")})`
        : "";
      return `- ${outcome.path}: revoked${removed}`;
    }
    case "already_revoked":
      return `- ${outcome.path}: already not writable${
        outcome.reason !== undefined ? ` (${outcome.reason})` : ""
      }`;
    case "covered_by_ancestor":
      return `- ${outcome.path}: still writable via ${outcome.coveredBy}; revoke ${outcome.coveredBy} to remove access${residual}`;
    case "permanently_writable":
      return `- ${outcome.path}: still writable via ${outcome.coveredBy} (default writable root); cannot be revoked${residual}`;
    case "partially_revoked": {
      const removed = outcome.removedScopes?.length
        ? ` (removed ${outcome.removedScopes.join(", ")})`
        : "";
      const remaining = outcome.remainingWritableRoots?.join(", ") ?? "";
      return `- ${outcome.path}: partially revoked${removed}; still writable: ${remaining}`;
    }
    case "rejected":
      return `- ${outcome.path}: rejected (${outcome.reason ?? "unknown reason"})`;
  }
}

function formatRevokeResult(result: RevokeWriteAccessResult): string {
  if (!result.ok) return formatConfigError(result);
  return result.outcomes.length === 0
    ? "No paths processed."
    : result.outcomes.map(formatRevokeOutcome).join("\n");
}

function revokeResultIsError(result: RevokeWriteAccessResult): boolean {
  if (!result.ok) return true;
  return result.outcomes.some(
    (outcome) =>
      outcome.status === "rejected" ||
      outcome.status === "covered_by_ancestor" ||
      outcome.status === "permanently_writable" ||
      outcome.status === "partially_revoked",
  );
}

export function createRequestWriteAccessTool() {
  return defineTool({
    name: REQUEST_WRITE_ACCESS_TOOL_NAME,
    label: "Request write access",
    description:
      "Request write access to files or directories outside the current working directory and temp directory. Choose the appropriate scope; granted paths include all descendants. Requires user approval.",
    promptSnippet: "Request write access to files or directories",
    parameters: requestWriteAccessSchema,
    executionMode: "sequential",
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const workspace = await resolveProjectWorkspace(ctx.cwd);
      const confirmApproval = createApprovalFn(ctx, signal);
      const result = await requestWriteScopes({
        workspace,
        paths: params.paths,
        ...(params.reason !== undefined ? { reason: params.reason } : {}),
        ...(signal !== undefined ? { signal } : {}),
        ...(confirmApproval !== undefined ? { confirmApproval } : {}),
      });

      return {
        content: [{ type: "text", text: formatRequestResult(result) }],
        details: result,
        ...(requestResultIsError(result) ? { isError: true } : {}),
      };
    },
  });
}

export function createRevokeWriteAccessTool() {
  return defineTool({
    name: REVOKE_WRITE_ACCESS_TOOL_NAME,
    label: "Revoke write access",
    description:
      "Revoke write access to paths and their descendants when it is no longer needed.",
    promptSnippet: "Revoke write access to files or directories",
    parameters: revokeWriteAccessSchema,
    executionMode: "sequential",
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const workspace = await resolveProjectWorkspace(ctx.cwd);
      const result = await revokeWriteScopes({
        workspace,
        paths: params.paths,
      });

      return {
        content: [{ type: "text", text: formatRevokeResult(result) }],
        details: result,
        ...(revokeResultIsError(result) ? { isError: true } : {}),
      };
    },
  });
}
