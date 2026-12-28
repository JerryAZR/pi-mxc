import os from "node:os";
import { StringEnum } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  EDIT_PERMISSIONS_ACTIONS,
  editPermissions,
  type AddPathOutcome,
  type EditPermissionsAction,
  type EditPermissionsResult,
  type RemovePathOutcome,
} from "./edit-permissions.ts";
import { createWorkspace } from "./workspace.ts";

export const EDIT_PERMISSIONS_TOOL_NAME = "edit_permissions";

const editPermissionsSchema = Type.Object({
  paths: Type.Array(Type.String(), {
    minItems: 1,
    description:
      "Directory paths to add to or remove from the writable whitelist. Relative paths resolve against the current working directory.",
  }),
  action: StringEnum(EDIT_PERMISSIONS_ACTIONS, {
    description:
      'Use "add" to request write access to directories (requires user approval) or "remove" to drop whitelist entries (no approval needed).',
  }),
  reason: Type.Optional(
    Type.String({
      description: "Optional short explanation shown to the user when requesting approval.",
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
  const lines: string[] = [`edit_permissions (${result.action})`];

  if (!result.ok) {
    lines.push("Config error:");
    for (const issue of result.issues) {
      lines.push(`- [${issue.code}] ${issue.message}`);
    }
    lines.push(`Config: ${result.configPath}`);
    return lines.join("\n");
  }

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

  lines.push("Effective whitelist:");
  if (result.whitelist.length === 0) {
    lines.push("  (none)");
  } else {
    for (const entry of result.whitelist) {
      lines.push(`  - ${entry}`);
    }
  }
  lines.push(`Config: ${result.configPath}`);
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
      "Add or remove writable directory entries in the project's pi-mxc permission config (.pi/mxc-config.toml). Only directories are accepted; relative paths resolve against the current working directory. Adding paths requires user approval; removing paths does not.",
    promptSnippet: "Manage writable directories in .pi/mxc-config.toml",
    promptGuidelines: [
      "Use edit_permissions to request write access to directories outside the project and temp directory; do not edit .pi/mxc-config.toml directly.",
      "edit_permissions adding a path requires user approval; removing a path does not.",
    ],
    parameters: editPermissionsSchema,
    executionMode: "sequential",
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const workspace = createWorkspace({ projectRoot: ctx.cwd, tmpDir: os.tmpdir() });
      const result = await editPermissions({
        workspace,
        paths: params.paths,
        action: params.action as EditPermissionsAction,
        reason: params.reason,
        signal,
        confirmApproval: ctx.hasUI
          ? async (request) => {
              const choice = await ctx.ui.confirm(
                request.title,
                request.message,
                signal !== undefined ? { signal } : undefined,
              );
              return choice === true;
            }
          : undefined,
      });

      return {
        content: [{ type: "text", text: formatResult(result) }],
        details: result,
        ...(resultIsError(result) ? { isError: true } : {}),
      };
    },
  });
}
