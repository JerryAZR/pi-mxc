import {
  createPowerShellToolDefinition,
  type ExtensionAPI,
  type PowerShellOperations,
} from "@earendil-works/pi-coding-agent";
import { createMxcPowerShellOperations } from "./shell-operations.ts";
import type { StatusController } from "./status.ts";
import { detectMxcSupport, type MxcSupport } from "./support.ts";

export interface SessionToolDependencies {
  platform?: NodeJS.Platform;
  detectSupport?: (platform: NodeJS.Platform) => Promise<MxcSupport>;
  createPowerShellOperations?: () => Promise<PowerShellOperations> | PowerShellOperations;
  status: StatusController;
}

/**
 * On supported Windows hosts, replace the bash default with PowerShell:
 * MSYS2/Git Bash cannot run inside MXC ProcessContainer, while PowerShell can.
 */
export function windowsActiveTools(active: readonly string[]): string[] {
  if (active.length === 0) return [];
  const next = active.filter((name) => name !== "bash");
  if (!next.includes("powershell")) next.push("powershell");
  return next;
}

export function registerSessionTools(
  pi: ExtensionAPI,
  dependencies: SessionToolDependencies,
): void {
  const platform = dependencies.platform ?? process.platform;
  const detectSupport =
    dependencies.detectSupport ?? ((target) => detectMxcSupport(target));
  const status = dependencies.status;
  const createOperations =
    dependencies.createPowerShellOperations ??
    (() => createMxcPowerShellOperations({ status }));

  let powerShellRegistered = false;

  pi.on("session_start", async (_event, ctx) => {
    status.bind(ctx.ui);
    const support = await detectSupport(platform);
    if (!support.supported) {
      const reason = support.reason ?? "MXC is unavailable";
      status.setIssue(
        "availability",
        `MXC shell sandbox unavailable (${reason}); shell tools are not sandboxed`,
      );
      return;
    }

    if (!powerShellRegistered) {
      const operations = await createOperations();
      const { promptGuidelines: _promptGuidelines, ...definition } =
        createPowerShellToolDefinition(ctx.cwd, { operations });
      pi.registerTool({
        ...definition,
        description: "Execute a PowerShell command in the current working directory.",
        defaultActive: false,
      });
      powerShellRegistered = true;
    }

    const active = pi.getActiveTools();
    const next = windowsActiveTools(active);
    if (
      next.length !== active.length ||
      next.some((name, index) => name !== active[index])
    ) {
      pi.setActiveTools(next);
    }

    status.clearAll();
  });

  pi.on("session_shutdown", () => {
    status.unbind();
  });
}
