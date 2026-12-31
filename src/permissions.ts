import type { ApprovalFn, ApprovalRequest } from "./approval.ts";
import {
  isConfigPath,
  updateConfig,
  type ConfigIssue,
} from "./config.ts";
import { resolveEffectivePolicy } from "./effective-policy.ts";
import {
  comparisonKey,
  isPathWithin,
  isStrictPathWithin,
} from "./paths.ts";
import { resolveAgentPath } from "./path-resolver.ts";
import { validateWritableTarget } from "./path-validation.ts";
import { errorMessage } from "./util.ts";
import type { Workspace } from "./workspace.ts";
import {
  createWriteScopeSet,
  type RemoveScopeResult,
  type ScopeCoverage,
} from "./write-scopes.ts";

interface PreparedInput {
  raw: string;
  path?: string;
  error?: string;
}

export interface ConfigErrorResult {
  readonly ok: false;
  readonly issues: readonly ConfigIssue[];
}

export type RequestWriteAccessStatus =
  | "granted"
  | "already_writable"
  | "rejected"
  | "denied";

export interface RequestWriteAccessOutcome {
  readonly path: string;
  readonly status: RequestWriteAccessStatus;
  readonly reason?: string;
  readonly coveredBy?: string;
  readonly supersededScopes?: readonly string[];
}

export type RequestWriteAccessResult =
  | {
      readonly ok: true;
      readonly outcomes: readonly RequestWriteAccessOutcome[];
      readonly approvalNote?: string;
    }
  | ConfigErrorResult;

export interface RequestWriteAccessParams {
  workspace: Workspace;
  paths: readonly string[];
  reason?: string;
  signal?: AbortSignal;
  confirmApproval?: ApprovalFn;
}

export type RevokeWriteAccessStatus =
  | "revoked"
  | "already_revoked"
  | "covered_by_ancestor"
  | "permanently_writable"
  | "partially_revoked"
  | "rejected";

export interface RevokeWriteAccessOutcome {
  readonly path: string;
  readonly status: RevokeWriteAccessStatus;
  readonly reason?: string;
  readonly coveredBy?: string;
  readonly removedScopes?: readonly string[];
  readonly remainingWritableRoots?: readonly string[];
}

export type RevokeWriteAccessResult =
  | {
      readonly ok: true;
      readonly outcomes: readonly RevokeWriteAccessOutcome[];
    }
  | ConfigErrorResult;

export interface RevokeWriteAccessParams {
  workspace: Workspace;
  paths: readonly string[];
}

interface RequestCandidate {
  readonly index: number;
  readonly path: string;
  readonly missing: boolean;
  readonly coveredRequested: string[];
  readonly supersededScopes: readonly string[];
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

function approvalMessage(
  candidates: readonly RequestCandidate[],
  reason?: string,
): string {
  const lines: string[] = ["Grant write access to:", ""];
  for (const candidate of candidates) {
    const suffix = candidate.missing ? " (does not exist yet)" : "";
    lines.push(`  - ${candidate.path}${suffix}`);
    if (candidate.coveredRequested.length > 0) {
      lines.push(`    also covers requested: ${candidate.coveredRequested.join(", ")}`);
    }
    if (candidate.supersededScopes.length > 0) {
      lines.push(`    supersedes existing: ${candidate.supersededScopes.join(", ")}`);
    }
  }
  lines.push("", "Granted paths include all descendants.");
  if (reason !== undefined && reason.trim() !== "") {
    lines.push("", `Reason: ${reason.trim()}`);
  }
  lines.push("", "Approved paths are saved to .pi-mxc.toml.");
  return lines.join("\n");
}

function settledOutcomes<T>(outcomes: readonly (T | undefined)[]): T[] {
  return outcomes.filter((outcome): outcome is T => outcome !== undefined);
}

export async function requestWriteScopes(
  params: RequestWriteAccessParams,
): Promise<RequestWriteAccessResult> {
  const { workspace } = params;
  const resolved = await resolveEffectivePolicy(workspace);
  if (resolved.issues.length > 0) {
    return { ok: false, issues: resolved.issues };
  }

  const policy = resolved.policy;
  const prepared = await prepareInputs(workspace, params.paths);
  const outcomes = new Array<RequestWriteAccessOutcome | undefined>(prepared.length);
  const validCandidates: Array<{ index: number; path: string; missing: boolean }> = [];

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
    if (isConfigPath(workspace, target)) {
      outcomes[index] = {
        path: target,
        status: "rejected",
        reason: "The pi-mxc config file is managed and cannot be modified",
      };
      continue;
    }

    const coverage: ScopeCoverage | undefined = policy.findCoverage(target);
    if (coverage !== undefined) {
      outcomes[index] = {
        path: target,
        status: "already_writable",
        coveredBy: coverage.scope,
      };
      continue;
    }

    const validation = await validateWritableTarget(target);
    if (!validation.ok) {
      outcomes[index] = {
        path: target,
        status: "rejected",
        reason: validation.reason,
      };
      continue;
    }

    validCandidates.push({ index, path: target, missing: validation.missing });
  }

  const maximalCandidates: RequestCandidate[] = validCandidates
    .filter(
      (candidate) =>
        !validCandidates.some(
          (other) =>
            other.index !== candidate.index &&
            isStrictPathWithin(other.path, candidate.path, workspace.flavor),
        ),
    )
    .map((candidate) => ({
      ...candidate,
      coveredRequested: [] as string[],
      supersededScopes: policy.findDescendantScopes(candidate.path),
    }));

  const maximalByInputIndex = new Map<number, RequestCandidate>();
  for (const candidate of validCandidates) {
    const maximal = maximalCandidates.find((entry) =>
      isPathWithin(entry.path, candidate.path, workspace.flavor),
    );
    if (maximal === undefined) continue; // unreachable for a finite candidate set
    maximalByInputIndex.set(candidate.index, maximal);
    if (maximal.index !== candidate.index) {
      maximal.coveredRequested.push(candidate.path);
    }
  }

  if (maximalCandidates.length === 0) {
    return { ok: true, outcomes: settledOutcomes(outcomes) };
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
      title: "Grant write access?",
      message: approvalMessage(maximalCandidates, params.reason),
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
    for (const candidate of validCandidates) {
      const input = prepared[candidate.index]!;
      outcomes[candidate.index] = {
        path: input.path!,
        status: "denied",
        reason: denyReason,
      };
    }
    return {
      ok: true,
      outcomes: settledOutcomes(outcomes),
      ...(approvalNote !== undefined ? { approvalNote } : {}),
    };
  }

  const addResults = new Map<
    string,
    {
      status: "added" | "already_covered";
      removedScopes: readonly string[];
      coveredBy?: string;
    }
  >();
  const maximalPaths = maximalCandidates.map((candidate) => candidate.path);
  const updated = await updateConfig(workspace, (current) => {
    const currentSet = createWriteScopeSet(workspace, current.whitelist);
    for (const candidatePath of maximalPaths) {
      const added = currentSet.addScope(candidatePath);
      addResults.set(candidatePath, {
        status: added.status,
        removedScopes: added.removedScopes,
        ...(added.coverage !== undefined
          ? { coveredBy: added.coverage.scope }
          : {}),
      });
    }
    return { ...current, whitelist: [...currentSet.scopes] };
  });
  if (!updated.ok) return { ok: false, issues: updated.issues };

  const finalSet = createWriteScopeSet(workspace, updated.config.whitelist);
  for (let index = 0; index < prepared.length; index += 1) {
    const input = prepared[index]!;
    const existing = outcomes[index];
    if (existing !== undefined) {
      if (existing.status === "already_writable") {
        const finalCoverage = finalSet.findCoverage(existing.path);
        if (finalCoverage !== undefined) {
          outcomes[index] = {
            ...existing,
            coveredBy: finalCoverage.scope,
          };
        }
      }
      continue;
    }

    const maximal = maximalByInputIndex.get(index);
    if (maximal === undefined) continue;
    if (maximal.index !== index) {
      const finalCoverage = finalSet.findCoverage(input.path!);
      outcomes[index] = {
        path: input.path!,
        status: "granted",
        coveredBy: finalCoverage?.scope ?? maximal.path,
      };
      continue;
    }

    const added = addResults.get(input.path!);
    if (added?.status === "already_covered" && added.coveredBy !== undefined) {
      outcomes[index] = {
        path: input.path!,
        status: "already_writable",
        coveredBy: added.coveredBy,
      };
      continue;
    }
    outcomes[index] = {
      path: input.path!,
      status: "granted",
      ...(added !== undefined && added.removedScopes.length > 0
        ? { supersededScopes: added.removedScopes }
        : {}),
    };
  }

  return {
    ok: true,
    outcomes: settledOutcomes(outcomes),
    ...(approvalNote !== undefined ? { approvalNote } : {}),
  };
}

export async function revokeWriteScopes(
  params: RevokeWriteAccessParams,
): Promise<RevokeWriteAccessResult> {
  const { workspace } = params;
  const resolved = await resolveEffectivePolicy(workspace);
  if (resolved.issues.length > 0) {
    return { ok: false, issues: resolved.issues };
  }

  const prepared = await prepareInputs(workspace, params.paths);
  const outcomes = new Array<RevokeWriteAccessOutcome | undefined>(prepared.length);
  const targets: Array<{ index: number; path: string }> = [];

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
    if (isConfigPath(workspace, target)) {
      outcomes[index] = {
        path: target,
        status: "already_revoked",
        reason: "The pi-mxc config file is managed and never writable",
      };
      continue;
    }
    targets.push({ index, path: target });
  }

  if (targets.length === 0) {
    return { ok: true, outcomes: settledOutcomes(outcomes) };
  }

  // Reduce nested requested targets to their top-most requested ancestor.
  // Removing those roots covers every requested path; nested inputs then only
  // need an outcome derived from the post-root state.
  const roots = targets.filter(
    (target) =>
      !targets.some(
        (other) =>
          other.index !== target.index &&
          isStrictPathWithin(other.path, target.path, workspace.flavor),
      ),
  );
  const nestedTargets = targets.filter(
    (target) => !roots.some((root) => root.index === target.index),
  );

  const resultsByIndex = new Map<number, RemoveScopeResult>();
  let changed = false;
  const updated = await updateConfig(workspace, (current) => {
    const currentSet = createWriteScopeSet(workspace, current.whitelist);
    for (const root of roots) {
      const result = currentSet.removeScope(root.path);
      resultsByIndex.set(root.index, result);
      if (result.status === "removed") changed = true;
    }
    // A nested target is below a processed root; no scope can remain under it,
    // so these calls only classify the post-root outcome.
    for (const target of nestedTargets) {
      resultsByIndex.set(target.index, currentSet.removeScope(target.path));
    }
    if (!changed) return null;
    return { ...current, whitelist: [...currentSet.scopes] };
  });
  if (!updated.ok) return { ok: false, issues: updated.issues };

  const setOutcome = (
    target: { index: number; path: string },
    result: RemoveScopeResult,
  ): void => {
    const { removedScopes, remainingDefaultRoots } = result;
    const residual =
      remainingDefaultRoots.length > 0
        ? { remainingWritableRoots: remainingDefaultRoots }
        : {};

    if (result.status === "covered_by_default") {
      outcomes[target.index] = {
        path: target.path,
        status: "permanently_writable",
        coveredBy: result.coverage!.scope,
        ...residual,
      };
      return;
    }

    if (result.status === "covered_by_ancestor") {
      outcomes[target.index] = {
        path: target.path,
        status: "covered_by_ancestor",
        coveredBy: result.coverage!.scope,
        ...residual,
      };
      return;
    }

    if (remainingDefaultRoots.length > 0) {
      outcomes[target.index] = {
        path: target.path,
        status: "partially_revoked",
        ...(removedScopes.length > 0 ? { removedScopes } : {}),
        remainingWritableRoots: remainingDefaultRoots,
      };
      return;
    }

    if (result.status === "removed") {
      outcomes[target.index] = {
        path: target.path,
        status: "revoked",
        removedScopes,
      };
      return;
    }

    outcomes[target.index] = {
      path: target.path,
      status: "already_revoked",
    };
  };

  for (const target of targets) {
    setOutcome(target, resultsByIndex.get(target.index)!);
  }

  return { ok: true, outcomes: settledOutcomes(outcomes) };
}
