import os from "node:os";
import {
  isToolCallEventType,
  type ExtensionAPI,
  type ExtensionContext,
  type ToolCallEvent,
  type ToolCallEventResult,
} from "@earendil-works/pi-coding-agent";
import { isConfigPath, loadConfig } from "./config.ts";
import { isWindowsTempShellPath, resolveAgentPath } from "./path-resolver.ts";
import { errorMessage } from "./util.ts";
import { checkWritablePath, createResolvedWorkspace } from "./workspace.ts";

export async function guardWriteOrEditToolCall(
  event: ToolCallEvent,
  ctx: Pick<ExtensionContext, "cwd">,
): Promise<ToolCallEventResult | undefined> {
  if (!isToolCallEventType("write", event) && !isToolCallEventType("edit", event)) {
    return undefined;
  }

  const workspace = await createResolvedWorkspace({
    projectRoot: ctx.cwd,
    tmpDir: os.tmpdir(),
  });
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

  const loaded = await loadConfig(workspace);
  const whitelist = loaded.ok ? loaded.config.whitelist : [];
  if (!checkWritablePath(workspace, whitelist, target).allowed) {
    const reason = isConfigPath(workspace, target)
      ? "The pi-mxc config file is managed; use edit_permissions to change permissions."
      : `Write access to ${target} is not allowed; use edit_permissions to request access.`;
    return { block: true, reason };
  }

  if (workspace.flavor === "windows" && isWindowsTempShellPath(rawPath)) {
    event.input.path = target;
  }
  return undefined;
}

export function registerWriteGuard(pi: ExtensionAPI): void {
  pi.on("tool_call", async (event, ctx) => guardWriteOrEditToolCall(event, ctx));
}
