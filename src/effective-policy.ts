import { createAccessPolicy, type AccessPolicy } from "./access-policy.ts";
import { loadConfig, type ConfigIssue } from "./config.ts";
import type { StatusWriter } from "./status.ts";
import type { Workspace } from "./workspace.ts";

export interface EffectivePolicy {
  readonly policy: AccessPolicy;
  readonly issues: ConfigIssue[];
  readonly configPath: string;
}

/**
 * Resolve the effective filesystem policy and config issues in one place.
 * Invalid config falls back to the default writable roots (empty whitelist)
 * and reports structured issues instead of silently producing a policy.
 */
export async function resolveEffectivePolicy(
  workspace: Workspace,
): Promise<EffectivePolicy> {
  const loaded = await loadConfig(workspace);
  if (!loaded.ok) {
    return {
      policy: createAccessPolicy(workspace, []),
      issues: loaded.issues,
      configPath: loaded.path,
    };
  }
  return {
    policy: createAccessPolicy(workspace, loaded.config.whitelist),
    issues: [],
    configPath: loaded.path,
  };
}

export function summarizeConfigIssues(issues: readonly ConfigIssue[]): string {
  const first = issues[0];
  if (first === undefined) return "";
  const summary = `[${first.code}] ${first.message}`;
  return issues.length === 1 ? summary : `${summary} (+${issues.length - 1} more)`;
}

/** Report invalid config through the shared footer status channel. */
export function applyConfigStatus(
  status: StatusWriter | undefined,
  issues: readonly ConfigIssue[],
): void {
  if (status === undefined) return;
  if (issues.length > 0) {
    status.setIssue(
      "config",
      `Invalid pi-mxc config (${summarizeConfigIssues(issues)}); using default writable roots`,
    );
  } else {
    status.clearIssue("config");
  }
}
