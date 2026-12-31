import { accessSync, constants as fsConstants, statSync } from "node:fs";
import { join } from "node:path";
import { errorMessage } from "./util.ts";

export interface MxcSupport {
  supported: boolean;
  reason?: string;
  warnings?: string[];
}

export interface PlatformSupportProbe {
  isSupported: boolean;
  reason?: string;
  availableMethods: readonly string[];
}

export interface SupportDependencies {
  getPlatformSupport?: () =>
    | PlatformSupportProbe
    | Promise<PlatformSupportProbe>;
  hasLinuxNetwork?: () => boolean;
}

export const LINUX_NETWORK_DISABLED_WARNING =
  "slirp4netns was not found; shell network access is disabled in the sandbox";

const MXC_EXECUTABLE_FALLBACK_DIRS = [
  "/usr/local/sbin",
  "/usr/local/bin",
  "/usr/sbin",
  "/usr/bin",
  "/sbin",
  "/bin",
];

function isExecutableFile(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * MXC's Bubblewrap backend needs slirp4netns to provide outbound networking.
 * Its lookup covers PATH plus the standard fallback directories, so mirror
 * that here to decide whether commands run with network enabled or denied.
 */
export function hasSlirp4netns(env: NodeJS.ProcessEnv = process.env): boolean {
  const pathDirs = (env.PATH ?? "").split(":").filter((dir) => dir.length > 0);
  const dirs = [...new Set([...pathDirs, ...MXC_EXECUTABLE_FALLBACK_DIRS])];
  return dirs.some((dir) => isExecutableFile(join(dir, "slirp4netns")));
}

async function defaultGetPlatformSupport(): Promise<PlatformSupportProbe> {
  const { getPlatformSupport } = await import("@microsoft/mxc-sdk/v1");
  return getPlatformSupport();
}

/**
 * Package "engines.node" declares the SDK-wide floor (>=24.0.0) for every
 * platform. Windows native stdio additionally requires the narrower range
 * below; that platform-specific requirement is enforced here rather than in
 * package.json so non-Windows platforms are not constrained by Windows
 * transport details.
 *
 * MXC's Windows native stdio range: Node 24.21+ or Node 26.8+.
 */
function supportsWindowsNodeVersion(version: string): boolean {
  const match = version.match(/^(\d+)\.(\d+)/);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major === 24) return minor >= 21;
  if (major === 26) return minor >= 8;
  return major > 26;
}

async function probeMxcMethod(
  dependencies: SupportDependencies,
  method: string,
  methodName: string,
): Promise<MxcSupport> {
  try {
    const getPlatformSupport =
      dependencies.getPlatformSupport ?? defaultGetPlatformSupport;
    const support = await getPlatformSupport();
    if (!support.isSupported) {
      return {
        supported: false,
        reason: support.reason?.trim() || "MXC is not supported on this host",
      };
    }
    if (!support.availableMethods.includes(method)) {
      return {
        supported: false,
        reason: `MXC ${methodName} is not available on this host`,
      };
    }
    return { supported: true };
  } catch (error) {
    return { supported: false, reason: errorMessage(error) };
  }
}

async function detectWindowsSupport(
  nodeVersion: string,
  dependencies: SupportDependencies,
): Promise<MxcSupport> {
  if (!supportsWindowsNodeVersion(nodeVersion)) {
    return {
      supported: false,
      reason: `Node.js ${nodeVersion} does not support MXC native stdio on Windows (requires 24.21+ on Node 24, or 26.8+)`,
    };
  }
  return probeMxcMethod(dependencies, "processcontainer", "ProcessContainer");
}

async function detectLinuxSupport(
  dependencies: SupportDependencies,
): Promise<MxcSupport> {
  const probed = await probeMxcMethod(dependencies, "bubblewrap", "Bubblewrap");
  if (!probed.supported) return probed;
  const hasNetwork = (dependencies.hasLinuxNetwork ?? hasSlirp4netns)();
  return {
    supported: true,
    ...(hasNetwork
      ? {}
      : {
          warnings: [LINUX_NETWORK_DISABLED_WARNING],
        }),
  };
}

/**
 * Per-platform capability gate for the sandboxed shell. Each platform owns its
 * own runtime and backend requirements; platforms not yet implemented report
 * unsupported without probing MXC.
 */
export async function detectMxcSupport(
  platform: NodeJS.Platform = process.platform,
  nodeVersion: string = process.versions.node,
  dependencies: SupportDependencies = {},
): Promise<MxcSupport> {
  switch (platform) {
    case "win32":
      return detectWindowsSupport(nodeVersion, dependencies);
    case "linux":
      return detectLinuxSupport(dependencies);
    default:
      return {
        supported: false,
        reason: "shell sandboxing is not implemented on this platform yet",
      };
  }
}
