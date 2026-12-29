import { createAccessPolicy } from "./access-policy.ts";
import { updateConfig, type ConfigIssue } from "./config.ts";
import { resolveEffectivePolicy } from "./effective-policy.ts";
import type { ApprovalFn, ApprovalRequest } from "./approval.ts";
import { resolveAgentPath } from "./path-resolver.ts";
import { validateWritableTarget } from "./path-validation.ts";
import { comparisonKey, dedupePaths, isSamePath } from "./paths.ts";
import { errorMessage } from "./util.ts";
import type { Workspace } from "./workspace.ts";

export const EDIT_PERMISSIONS_ACTIONS = ["add", "remove"] as const;
export type EditPermissionsAction = (typeof EDIT_PERMISSIONS_ACTIONS)[number];

export interface AddPathOutcome {
  path: string;
  status: "added" | "already_allowed" | "rejected" | "denied";
  reason?: string;
  coveredBy?: string;
}

export interface RemovePathOutcome {
  path: string;
  status: "removed" | "not_found" | "rejected";
  reason?: string;
  stillWritableByDefault?: string;
}

export type EditPermissionsOutcome = AddPathOutcome | RemovePathOutcome;

export type EditPermissionsResult =
  | {
      ok: true;
      action: "add";
      configPath: string;
      whitelist: string[];
      approvalNote?: string;
      outcomes: AddPathOutcome[];
    }
  | {
      ok: true;
      action: "remove";
      configPath: string;
      whitelist: string[];
      outcomes: RemovePathOutcome[];
    }
  | {
      ok: false;
      action: EditPermissionsAction;
      configPath: string;
      issues: ConfigIssue[];
    };

export interface EditPermissionsParams {
  workspace: Workspace;
  paths: readonly string[];
  action: EditPermissionsAction;
  reason?: string;
  signal?: AbortSignal;
  confirmApproval?: ApprovalFn;
}

interface PreparedInput {
  raw: string;
  path?: string;
  error?: string;
}

interface Candidate {
  index: number;
  path: string;
  missing: boolean;
}

async function prepareInputs(
  workspace: Workspace,
  paths: readonly string[],
): Promise<PreparedInput[]> {
  const prepared: PreparedInput[] = [];
  const seen = new Set<string>();

  for (const raw of paths) {
    if (typeof raw !== "string" || raw.trim() === "" || raw.includes("\0")) {
      prepared.push({ raw: String(raw), error: "Path must be a non-empty string" });
      continue;
    }

    let normalized: string;
    try {
      normalized = await resolveAgentPath(raw, workspace.cwd, {
        flavor: workspace.flavor,
        tmpDir: workspace.tmpDir,
      });
    } catch (error) {
      prepared.push({ raw, error: `Invalid path: ${errorMessage(error)}` });
      continue;
    }

    const key = comparisonKey(normalized, workspace.flavor);
    if (seen.has(key)) continue;
    seen.add(key);
    prepared.push({ raw, path: normalized });
  }

  return prepared;
}

function approvalMessage(candidates: readonly Candidate[], reason?: string): string {
  const lines: string[] = ["pi-mxc wants to allow writing to:", ""];
  for (const candidate of candidates) {
    const suffix = candidate.missing ? " (does not exist yet)" : "";
    lines.push(`  - ${candidate.path}${suffix}`);
  }
  if (reason !== undefined && reason.trim() !== "") {
    lines.push("", `Reason: ${reason.trim()}`);
  }
  lines.push("", "Approved paths are saved to .pi-mxc.toml.");
  return lines.join("\n");
}

function configErrorResult(
  action: EditPermissionsAction,
  configPath: string,
  issues: ConfigIssue[],
): EditPermissionsResult {
  return { ok: false, action, configPath, issues };
}

function settledOutcomes<T extends EditPermissionsOutcome>(
  outcomes: readonly (T | undefined)[],
): T[] {
  return outcomes.filter((outcome): outcome is T => outcome !== undefined);
}

async function addPaths(
  params: EditPermissionsParams,
  prepared: readonly PreparedInput[],
): Promise<EditPermissionsResult> {
  const { workspace } = params;
  const resolved = await resolveEffectivePolicy(workspace);
  if (resolved.issues.length > 0) {
    return configErrorResult("add", resolved.configPath, resolved.issues);
  }

  const outcomes = new Array<AddPathOutcome | undefined>(prepared.length);
  const candidates: Candidate[] = [];
  const policy = resolved.policy;

  for (let index = 0; index < prepared.length; index += 1) {
    const input = prepared[index]!;
    if (input.error !== undefined || input.path === undefined) {
      outcomes[index] = {
        path: input.path ?? input.raw,
        status: "rejected",
        reason: input.error ?? "Invalid path",
      };
      continue;
    }

    const target = input.path;
    const access = policy.checkWritable(target);
    if (access.allowed) {
      outcomes[index] = { path: target, status: "already_allowed", coveredBy: access.coveredBy };
      continue;
    }
    if (access.reason === "protected_config") {
      outcomes[index] = {
        path: target,
        status: "rejected",
        reason: "The pi-mxc config file is managed by the edit_permissions tool",
      };
      continue;
    }

    const validation = await validateWritableTarget(target);
    if (!validation.ok) {
      outcomes[index] = { path: target, status: "rejected", reason: validation.reason };
      continue;
    }

    candidates.push({ index, path: target, missing: validation.missing });
  }

  if (candidates.length === 0) {
    return {
      ok: true,
      action: "add",
      configPath: resolved.configPath,
      whitelist: [...policy.whitelist],
      outcomes: settledOutcomes(outcomes),
    };
  }

  let approved = false;
  let approvalNote: string | undefined;
  let denyReason: string;

  if (params.signal?.aborted) {
    denyReason = "Permission request aborted";
  } else if (params.confirmApproval === undefined) {
    denyReason = "No UI available to approve adding writable paths";
  } else {
    const request: ApprovalRequest = {
      title: "Allow write access?",
      message: approvalMessage(candidates, params.reason),
    };
    try {
      const decision = await params.confirmApproval(request);
      approved = decision.approved;
      approvalNote = decision.note;
      denyReason = "User denied permission";
    } catch (error) {
      denyReason = `Approval failed: ${errorMessage(error)}`;
    }
  }

  if (!approved) {
    for (const candidate of candidates) {
      outcomes[candidate.index] = {
        path: candidate.path,
        status: "denied",
        reason: denyReason,
      };
    }
    return {
      ok: true,
      action: "add",
      configPath: resolved.configPath,
      whitelist: [...policy.whitelist],
      ...(approvalNote !== undefined ? { approvalNote } : {}),
      outcomes: settledOutcomes(outcomes),
    };
  }

  const candidatePaths = candidates.map((candidate) => candidate.path);
  const updated = await updateConfig(workspace, (current) => ({
    ...current,
    whitelist: dedupePaths([...current.whitelist, ...candidatePaths], workspace.flavor),
  }));
  if (!updated.ok) return configErrorResult("add", updated.path, updated.issues);

  for (const candidate of candidates) {
    outcomes[candidate.index] = { path: candidate.path, status: "added" };
  }

  return {
    ok: true,
    action: "add",
    configPath: updated.path,
    whitelist: updated.config.whitelist,
    ...(approvalNote !== undefined ? { approvalNote } : {}),
    outcomes: settledOutcomes(outcomes),
  };
}

async function removePaths(
  params: EditPermissionsParams,
  prepared: readonly PreparedInput[],
): Promise<EditPermissionsResult> {
  const { workspace } = params;
  const outcomes = new Array<RemovePathOutcome | undefined>(prepared.length);
  const defaultPolicy = createAccessPolicy(workspace, []);

  const updated = await updateConfig(workspace, (current) => {
    const nextWhitelist = [...current.whitelist];
    let changed = false;

    for (let index = 0; index < prepared.length; index += 1) {
      const input = prepared[index]!;
      if (input.error !== undefined || input.path === undefined) {
        outcomes[index] = {
          path: input.path ?? input.raw,
          status: "rejected",
          reason: input.error ?? "Invalid path",
        };
        continue;
      }

      const target = input.path;
      const matchIndex = nextWhitelist.findIndex((entry) => isSamePath(entry, target, workspace.flavor));
      if (matchIndex === -1) {
        outcomes[index] = {
          path: target,
          status: "not_found",
          reason: "Not present in whitelist",
        };
        continue;
      }

      nextWhitelist.splice(matchIndex, 1);
      changed = true;
      const defaultAccess = defaultPolicy.checkWritable(target);
      outcomes[index] = {
        path: target,
        status: "removed",
        ...(defaultAccess.allowed ? { stillWritableByDefault: defaultAccess.coveredBy } : {}),
      };
    }

    return changed ? { ...current, whitelist: nextWhitelist } : null;
  });

  if (!updated.ok) return configErrorResult("remove", updated.path, updated.issues);

  return {
    ok: true,
    action: "remove",
    configPath: updated.path,
    whitelist: updated.config.whitelist,
    outcomes: settledOutcomes(outcomes),
  };
}

export async function editPermissions(params: EditPermissionsParams): Promise<EditPermissionsResult> {
  const prepared = await prepareInputs(params.workspace, params.paths);
  return params.action === "add"
    ? addPaths(params, prepared)
    : removePaths(params, prepared);
}
