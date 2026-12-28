import { StringEnum } from "@earendil-works/pi-ai";
import {
  defineTool,
  withFileMutationQueue,
  type ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { getConfigPath } from "./config.ts";
import {
  editPermissions,
  type EditPermissionsAction,
  type EditPermissionsResult,
  type PathOutcome,
} from "./edit-permissions.ts";

export const EDIT_PERMISSIONS_TOOL_NAME = "edit_permissions";

const editPermissionsSchema = Type.Object({
  paths: Type.Array(Type.String(), {
    minItems: 1,
    description:
      "Directory paths to add to or remove from the writable whitelist. Relative paths resolve against the current working directory.",
  }),
  action: StringEnum(["add", "remove"] as const, {
    description:
      'Use "add" to request write access to directories (requires user approval) or "remove" to drop whitelist entries (no approval needed).',
  }),
  reason: Type.Optional(
    Type.String({
      description: "Optional short explanation shown to the user when requesting approval.",
    }),
  ),
});

const OUTCOME_LABELS: Record<PathOutcome["status"], string> = {
  added: "added",
  already_allowed: "already allowed",
  removed: "removed",
  not_found: "not in whitelist",
  rejected: "rejected",
  denied: "denied",
};

function formatResult(result: EditPermissionsResult): string {
  const lines: string[] = [`edit_permissions (${result.action})`];

  if (result.configError !== undefined) {
    lines.push(`Config error: ${result.configError}`);
  }

  if (result.outcomes.length === 0) {
    lines.push("No paths processed.");
  } else {
    for (const outcome of result.outcomes) {
      const label = OUTCOME_LABELS[outcome.status];
      const details: string[] = [];
      if (outcome.reason !== undefined) details.push(outcome.reason);
      if (outcome.note !== undefined) details.push(outcome.note);
      const suffix = details.length > 0 ? ` (${details.join("; ")})` : "";
      lines.push(`- ${outcome.path}: ${label}${suffix}`);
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
  if (result.configError !== undefined) return true;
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
      const projectRoot = ctx.cwd;
      const configPath = getConfigPath(projectRoot);

      const result = await withFileMutationQueue(configPath, () =>
        editPermissions({
          projectRoot,
          cwd: ctx.cwd,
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
        }),
      );

      return {
        content: [{ type: "text", text: formatResult(result) }],
        details: result,
        ...(resultIsError(result) ? { isError: true } : {}),
      };
    },
  });
}

export type EditPermissionsToolContext = ExtensionToolContext;
