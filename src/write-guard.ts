import {
  isToolCallEventType,
  type ExtensionAPI,
  type ExtensionContext,
  type ToolCallEvent,
  type ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { resolveEffectivePolicy, summarizeConfigIssues } from "./effective-policy.ts";
import { isWindowsTempShellPath, resolveAgentPath } from "./path-resolver.ts";
import {
  createStatusController,
  type StatusWriter,
} from "./status.ts";
import { errorMessage } from "./util.ts";
import { resolveProjectWorkspace } from "./workspace.ts";

export async function guardWriteOrEditToolCall(
  event: ToolCallEvent,
  ctx: Pick<ExtensionContext, "cwd">,
  status: StatusWriter = createStatusController(),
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
  if (resolved.issues.length > 0) {
    status.setIssue(
      "config",
      `Invalid pi-mxc config (${summarizeConfigIssues(resolved.issues)}); using default writable roots`,
    );
  } else {
    status.clearIssue("config");
  }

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

export function registerWriteGuard(
  pi: ExtensionAPI,
  status: StatusWriter = createStatusController(),
): void {
  pi.on("tool_call", async (event, ctx) =>
    guardWriteOrEditToolCall(event, ctx, status),
  );
}
