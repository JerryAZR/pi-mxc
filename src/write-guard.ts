import {
  isToolCallEventType,
  type ExtensionAPI,
  type ExtensionContext,
  type ToolCallEvent,
  type ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import {
  applyConfigStatus,
  resolveEffectivePolicy,
  summarizeConfigIssues,
} from "./effective-policy.ts";
import { isWindowsTempShellPath, resolveAgentPath } from "./path-resolver.ts";
import type { StatusWriter } from "./status.ts";
import { errorMessage } from "./util.ts";
import { resolveProjectWorkspace } from "./workspace.ts";

export async function guardWriteOrEditToolCall(
  event: ToolCallEvent,
  ctx: Pick<ExtensionContext, "cwd">,
  status?: StatusWriter,
): Promise<ToolCallEventResult | undefined> {
  if (!isToolCallEventType("write", event) && !isToolCallEventType("edit", event)) {
    return undefined;
  }

  const workspace = await resolveProjectWorkspace(ctx.cwd);
  const rawPath = event.input.path;

  let target: string;
  try {
    target = await resolveAgentPath(rawPath, workspace.cwd, {
      flavor: workspace.flavor,
      tmpDir: workspace.tmpDir,
    });
  } catch (error) {
    return {
      block: true,
      reason: `Cannot resolve path "${rawPath}": ${errorMessage(error)}`,
    };
  }

  const resolved = await resolveEffectivePolicy(workspace);
  applyConfigStatus(status, resolved.issues);

  const access = resolved.policy.checkWritable(target);
  if (!access.allowed) {
    const reason =
      access.reason === "protected_config"
        ? "The pi-mxc config file is managed; use edit_permissions to change permissions."
        : resolved.issues.length > 0
          ? `Write access to ${target} is not allowed; use edit_permissions to request access. Config error: ${summarizeConfigIssues(resolved.issues)}`
          : `Write access to ${target} is not allowed; use edit_permissions to request access.`;
    return { block: true, reason };
  }

  if (workspace.flavor === "windows" && isWindowsTempShellPath(rawPath)) {
    event.input.path = target;
  }
  return undefined;
}

export function registerWriteGuard(pi: ExtensionAPI, status: StatusWriter): void {
  pi.on("tool_call", async (event, ctx) =>
    guardWriteOrEditToolCall(event, ctx, status),
  );
}
