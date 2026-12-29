import os from "node:os";
import { StringEnum } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createApprovalFn } from "./approval.ts";
import {
  EDIT_PERMISSIONS_ACTIONS,
  editPermissions,
  type AddPathOutcome,
  type EditPermissionsAction,
  type EditPermissionsResult,
  type RemovePathOutcome,
} from "./edit-permissions.ts";
import { createResolvedWorkspace } from "./workspace.ts";

export const EDIT_PERMISSIONS_TOOL_NAME = "edit_permissions";

const editPermissionsSchema = Type.Object({
  paths: Type.Array(Type.String(), {
    minItems: 1,
    description: "File or directory paths to add or remove.",
  }),
  action: StringEnum(EDIT_PERMISSIONS_ACTIONS, {
    description: '"add" requests access; "remove" drops entries.',
  }),
  reason: Type.Optional(
    Type.String({
      description: "Shown to the user when requesting approval.",
    }),
  ),
});

function describeAddOutcome(outcome: AddPathOutcome): string {
  switch (outcome.status) {
    case "added":
      return "added";
    case "already_allowed":
      return `already allowed (covered by ${outcome.coveredBy})`;
    case "rejected":
      return `rejected (${outcome.reason})`;
    case "denied":
      return `denied (${outcome.reason})`;
  }
}

function describeRemoveOutcome(outcome: RemovePathOutcome): string {
  switch (outcome.status) {
    case "removed":
      return outcome.stillWritableByDefault !== undefined
        ? `removed (still writable by default: ${outcome.stillWritableByDefault})`
        : "removed";
    case "not_found":
      return `not in whitelist (${outcome.reason})`;
    case "rejected":
      return `rejected (${outcome.reason})`;
  }
}

function formatResult(result: EditPermissionsResult): string {
  if (!result.ok) {
    if (result.issues.length === 1) {
      const issue = result.issues[0]!;
      return `Config error: [${issue.code}] ${issue.message}`;
    }
    return [
      "Config error:",
      ...result.issues.map((issue) => `- [${issue.code}] ${issue.message}`),
    ].join("\n");
  }

  const lines: string[] = [];
  if (result.outcomes.length === 0) {
    lines.push("No paths processed.");
  } else if (result.action === "add") {
    for (const outcome of result.outcomes) {
      lines.push(`- ${outcome.path}: ${describeAddOutcome(outcome)}`);
    }
  } else {
    for (const outcome of result.outcomes) {
      lines.push(`- ${outcome.path}: ${describeRemoveOutcome(outcome)}`);
    }
  }

  if (result.action === "add" && result.approvalNote !== undefined) {
    lines.push(`User note: ${JSON.stringify(result.approvalNote)}`);
  }
  return lines.join("\n");
}

function resultIsError(result: EditPermissionsResult): boolean {
  if (!result.ok) return true;
  return result.outcomes.some(
    (outcome) => outcome.status === "rejected" || outcome.status === "denied",
  );
}

export function createEditPermissionsTool() {
  return defineTool({
    name: EDIT_PERMISSIONS_TOOL_NAME,
    label: "Edit permissions",
    description:
      "Request write access to files or directories outside the current working directory and temp directory. Choose the appropriate scope; adding prompts the user for approval; removing does not.",
    promptSnippet: "Request write access to files or directories outside cwd and temp directory",
    parameters: editPermissionsSchema,
    executionMode: "sequential",
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const workspace = await createResolvedWorkspace({ projectRoot: ctx.cwd, tmpDir: os.tmpdir() });
      const result = await editPermissions({
        workspace,
        paths: params.paths,
        action: params.action as EditPermissionsAction,
        reason: params.reason,
        signal,
        confirmApproval: createApprovalFn(ctx, signal),
      });

      return {
        content: [{ type: "text", text: formatResult(result) }],
        details: result,
        ...(resultIsError(result) ? { isError: true } : {}),
      };
    },
  });
}
