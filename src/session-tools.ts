import {
  createPowerShellToolDefinition,
  type ExtensionAPI,
  type PowerShellOperations,
} from "@earendil-works/pi-coding-agent";
import { createMxcPowerShellOperations } from "./shell-operations.ts";
import { detectMxcSupport, type MxcSupport } from "./support.ts";

export const PI_MXC_STATUS_KEY = "pi-mxc";

export interface SessionToolDependencies {
  platform?: NodeJS.Platform;
  detectSupport?: () => Promise<MxcSupport>;
  createPowerShellOperations?: () => Promise<PowerShellOperations> | PowerShellOperations;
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
  dependencies: SessionToolDependencies = {},
): void {
  const platform = dependencies.platform ?? process.platform;
  const detectSupport = dependencies.detectSupport ?? detectMxcSupport;
  const createOperations =
    dependencies.createPowerShellOperations ?? createMxcPowerShellOperations;

  let powerShellRegistered = false;

  pi.on("session_start", async (_event, ctx) => {
    if (platform !== "win32") {
      ctx.ui.setStatus(
        PI_MXC_STATUS_KEY,
        "MXC shell sandbox unavailable: shell tools are not sandboxed",
      );
      return;
    }

    const support = await detectSupport();
    if (!support.supported) {
      const reason = support.reason ?? "MXC is unavailable";
      ctx.ui.setStatus(
        PI_MXC_STATUS_KEY,
        `MXC shell sandbox unavailable (${reason}); shell tools are not sandboxed`,
      );
      return;
    }

    if (!powerShellRegistered) {
      const operations = await createOperations();
      const definition = createPowerShellToolDefinition(ctx.cwd, { operations });
      pi.registerTool({ ...definition, defaultActive: false });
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

    ctx.ui.setStatus(PI_MXC_STATUS_KEY, undefined);
  });
}
