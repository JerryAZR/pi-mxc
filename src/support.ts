import { errorMessage } from "./util.ts";

export interface MxcSupport {
  supported: boolean;
  reason?: string;
}

/**
 * MXC's Windows native stdio transfer requires Node.js 24.21+ within the
 * Node.js 24 line, or Node.js 26.8+.
 */
export function supportsWindowsNativeStdio(version: string): boolean {
  const match = version.match(/^(\d+)\.(\d+)/);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major === 24) return minor >= 21;
  if (major === 26) return minor >= 8;
  return major > 26;
}

export async function detectMxcSupport(
  platform: NodeJS.Platform = process.platform,
  nodeVersion: string = process.versions.node,
): Promise<MxcSupport> {
  if (platform !== "win32") {
    return {
      supported: false,
      reason: "shell sandboxing is currently implemented only on Windows",
    };
  }

  if (!supportsWindowsNativeStdio(nodeVersion)) {
    return {
      supported: false,
      reason: `Node.js ${nodeVersion} does not support MXC native stdio on Windows (requires 24.21+ on Node 24, or 26.8+)`,
    };
  }

  try {
    const { getPlatformSupport } = await import("@microsoft/mxc-sdk/v1");
    const support = getPlatformSupport();
    if (!support.isSupported) {
      return {
        supported: false,
        reason: support.reason?.trim() || "MXC is not supported on this host",
      };
    }
    if (!support.availableMethods.includes("processcontainer")) {
      return {
        supported: false,
        reason: "MXC ProcessContainer is not available on this host",
      };
    }
    return { supported: true };
  } catch (error) {
    return { supported: false, reason: errorMessage(error) };
  }
}
