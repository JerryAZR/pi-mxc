import {
  createBashToolDefinition,
  createPowerShellToolDefinition,
  type BashOperations,
  type ExtensionAPI,
  type PowerShellOperations,
} from "@earendil-works/pi-coding-agent";
import {
  probeLinuxShell,
  type LinuxShellProbeResult,
} from "./linux-probe.ts";
import {
  createMxcBashOperations,
  createMxcPowerShellOperations,
} from "./shell-operations.ts";
import { setNetworkDegraded, type StatusController } from "./status.ts";
import {
  detectMxcSupport,
  type LinuxNetworkSupportCache,
  type MxcSupport,
} from "./support.ts";

export interface SessionToolDependencies {
  platform?: NodeJS.Platform;
  detectSupport?: (platform: NodeJS.Platform) => Promise<MxcSupport>;
  createPowerShellOperations?: () => Promise<PowerShellOperations> | PowerShellOperations;
  createBashOperations?: () => Promise<BashOperations> | BashOperations;
  probeLinuxShell?: (options: {
    cwd: string;
    shellPath?: string;
  }) => Promise<LinuxShellProbeResult>;
  status: StatusController;
}

/** Remove bash and ensure powershell is active on supported Windows hosts. */
export function windowsActiveTools(active: readonly string[]): string[] {
  if (active.length === 0) return [];
  const next = active.filter((name) => name !== "bash");
  if (!next.includes("powershell")) next.push("powershell");
  return next;
}

/**
 * On supported Windows hosts, replace the bash default with PowerShell:
 * MSYS2/Git Bash cannot run inside MXC ProcessContainer, while PowerShell can.
 * On supported Linux hosts, override the active bash tool with MXC operations.
 */
export function registerSessionTools(
  pi: ExtensionAPI,
  dependencies: SessionToolDependencies,
): void {
  const platform = dependencies.platform ?? process.platform;
  const detectSupport =
    dependencies.detectSupport ?? ((target) => detectMxcSupport(target));
  const status = dependencies.status;
  const createPowerShellOperations =
    dependencies.createPowerShellOperations ??
    (() => createMxcPowerShellOperations({ status }));
  const createBashOperations = dependencies.createBashOperations;

  let powerShellRegistered = false;
  let bashRegistered = false;
  const linuxNetworkCache: LinuxNetworkSupportCache = { support: "unknown" };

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

    if (platform === "win32") {
      if (!powerShellRegistered) {
        const operations = await createPowerShellOperations();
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
    } else if (platform === "linux") {
      if (!bashRegistered) {
        const settings = pi.getSettings();
        const shellPath = settings.shellPath;
        const commandPrefix = settings.shellCommandPrefix;
        const probe = await (dependencies.probeLinuxShell ?? probeLinuxShell)({
          cwd: ctx.cwd,
          ...(shellPath !== undefined ? { shellPath } : {}),
        });
        if (!probe.supported) {
          const reason = probe.reason ?? "MXC shell probe failed";
          status.setIssue(
            "availability",
            `MXC shell sandbox unavailable (${reason}); shell tools are not sandboxed`,
          );
          return;
        }
        linuxNetworkCache.support = probe.networkSupport;
        const operations = createBashOperations
          ? await createBashOperations()
          : createMxcBashOperations({
              status,
              shellPath,
              networkCache: linuxNetworkCache,
            });
        const definition = createBashToolDefinition(ctx.cwd, {
          operations,
          shellPath,
          commandPrefix,
        });
        pi.registerTool({ ...definition, defaultActive: false });
        bashRegistered = true;
      }
    }

    status.clearAll();
    setNetworkDegraded(
      status,
      platform === "linux" && linuxNetworkCache.support !== "supported",
    );
  });

  pi.on("session_shutdown", () => {
    status.unbind();
  });
}
