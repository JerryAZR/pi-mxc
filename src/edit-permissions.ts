import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { getConfigPath, loadConfig, saveConfig } from "./config.ts";
import {
  comparisonKey,
  dedupePaths,
  getDefaultWritableRoots,
  isPathWithin,
  isSamePath,
  normalizeAbsolutePath,
} from "./paths.ts";

export type EditPermissionsAction = "add" | "remove";

export type PathOutcomeStatus =
  | "added"
  | "already_allowed"
  | "removed"
  | "not_found"
  | "rejected"
  | "denied";

export interface PathOutcome {
  path: string;
  status: PathOutcomeStatus;
  reason?: string;
  note?: string;
}

export interface EditPermissionsResult {
  action: EditPermissionsAction;
  configPath: string;
  whitelist: string[];
  outcomes: PathOutcome[];
  configError?: string;
}

export interface ApprovalRequest {
  title: string;
  message: string;
  paths: string[];
  reason?: string;
}

export type ApprovalFn = (request: ApprovalRequest) => Promise<boolean>;

export interface EditPermissionsParams {
  /** Project root that owns `.pi/mxc-config.toml` and is writable by default. */
  projectRoot: string;
  /** Base directory for resolving relative input paths. */
  cwd: string;
  paths: readonly string[];
  action: EditPermissionsAction;
  reason?: string;
  signal?: AbortSignal;
  confirmApproval?: ApprovalFn;
  /** Override for tests. Defaults to the OS temp directory. */
  tmpDir?: string;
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNotFoundError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function findNearestExistingAncestor(target: string): Promise<string | undefined> {
  let current = path.dirname(target);
  while (true) {
    try {
      const stat = await fs.stat(current);
      return stat.isDirectory() ? current : `${current} (not a directory)`;
    } catch (error) {
      if (!isNotFoundError(error)) return undefined;
    }
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

type TargetValidation =
  | { ok: true; missing: boolean }
  | { ok: false; reason: string };

async function validateDirectoryTarget(target: string): Promise<TargetValidation> {
  try {
    const stat = await fs.stat(target);
    if (!stat.isDirectory()) {
      return { ok: false, reason: "Whitelist entries must be directories" };
    }
    return { ok: true, missing: false };
  } catch (error) {
    if (!isNotFoundError(error)) {
      return { ok: false, reason: `Cannot inspect path: ${errorMessage(error)}` };
    }
  }

  const parent = path.dirname(target);
  if (parent === target) {
    return { ok: false, reason: "Path is not a directory and has no parent directory" };
  }

  try {
    const stat = await fs.stat(parent);
    if (stat.isDirectory()) {
      return { ok: true, missing: true };
    }
    return { ok: false, reason: `Parent is not a directory: ${parent}` };
  } catch (error) {
    if (!isNotFoundError(error)) {
      return { ok: false, reason: `Cannot inspect parent ${parent}: ${errorMessage(error)}` };
    }
  }

  const ancestor = await findNearestExistingAncestor(target);
  return {
    ok: false,
    reason: ancestor
      ? `Parent directory does not exist: ${parent}. Nearest existing ancestor: ${ancestor}`
      : `Parent directory does not exist: ${parent}`,
  };
}

function prepareInputs(paths: readonly string[], cwd: string): PreparedInput[] {
  const prepared: PreparedInput[] = [];
  const seen = new Set<string>();

  for (const raw of paths) {
    if (typeof raw !== "string" || raw.trim() === "" || raw.includes("\0")) {
      prepared.push({ raw: String(raw), error: "Path must be a non-empty string" });
      continue;
    }

    let normalized: string;
    try {
      normalized = normalizeAbsolutePath(raw, cwd);
    } catch (error) {
      prepared.push({ raw, error: `Invalid path: ${errorMessage(error)}` });
      continue;
    }

    const key = comparisonKey(normalized);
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
  lines.push("", "Approved paths are saved to .pi/mxc-config.toml.");
  return lines.join("\n");
}

export async function editPermissions(params: EditPermissionsParams): Promise<EditPermissionsResult> {
  const projectRoot = normalizeAbsolutePath(params.projectRoot, params.projectRoot);
  const cwd = normalizeAbsolutePath(params.cwd, params.cwd);
  const configPath = getConfigPath(projectRoot);
  const prepared = prepareInputs(params.paths, cwd);
  const outcomes = new Array<PathOutcome | undefined>(prepared.length);

  const loaded = await loadConfig(projectRoot);
  if (loaded.errors.length > 0) {
    const configError = loaded.errors.join("; ");
    for (let index = 0; index < prepared.length; index += 1) {
      const input = prepared[index]!;
      outcomes[index] = {
        path: input.path ?? input.raw,
        status: "rejected",
        reason: `Invalid permission config: ${configError}`,
      };
    }
    return {
      action: params.action,
      configPath,
      whitelist: [],
      outcomes: outcomes.filter((outcome): outcome is PathOutcome => outcome !== undefined),
      configError,
    };
  }

  const tmpDir = params.tmpDir ?? os.tmpdir();
  const defaultRoots = getDefaultWritableRoots(projectRoot, tmpDir);
  let whitelist = [...loaded.config.whitelist];

  if (params.action === "remove") {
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
      const matchIndex = whitelist.findIndex((entry) => isSamePath(entry, target));
      if (matchIndex === -1) {
        outcomes[index] = {
          path: target,
          status: "not_found",
          reason: "Not present in whitelist",
        };
        continue;
      }

      whitelist.splice(matchIndex, 1);
      changed = true;

      const defaultRoot = defaultRoots.find((root) => isPathWithin(root, target));
      outcomes[index] = {
        path: target,
        status: "removed",
        ...(defaultRoot ? { note: `Still writable by default: ${defaultRoot}` } : {}),
      };
    }

    if (changed) {
      const saved = await saveConfig(projectRoot, whitelist);
      whitelist = saved.whitelist;
    }

    return {
      action: "remove",
      configPath,
      whitelist,
      outcomes: outcomes.filter((outcome): outcome is PathOutcome => outcome !== undefined),
    };
  }

  const candidates: Candidate[] = [];
  const existingWritableRoots = [...defaultRoots, ...whitelist];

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
    const allowedBy = existingWritableRoots.find((root) => isPathWithin(root, target));
    if (allowedBy !== undefined) {
      outcomes[index] = {
        path: target,
        status: "already_allowed",
        note: `Covered by ${allowedBy}`,
      };
      continue;
    }

    const validation = await validateDirectoryTarget(target);
    if (!validation.ok) {
      outcomes[index] = {
        path: target,
        status: "rejected",
        reason: validation.reason,
      };
      continue;
    }

    candidates.push({ index, path: target, missing: validation.missing });
  }

  if (candidates.length > 0) {
    let approved = false;
    let denyReason = "No UI available to approve adding writable directories";

    if (params.signal?.aborted) {
      denyReason = "Permission request aborted";
    } else if (params.confirmApproval !== undefined) {
      const title = "Allow write access to directories?";
      try {
        approved = await params.confirmApproval({
          title,
          message: approvalMessage(candidates, params.reason),
          paths: candidates.map((candidate) => candidate.path),
          reason: params.reason,
        });
      } catch (error) {
        denyReason = `Approval failed: ${errorMessage(error)}`;
      }
    }

    if (approved) {
      const updatedWhitelist = dedupePaths([
        ...whitelist,
        ...candidates.map((candidate) => candidate.path),
      ]);
      const saved = await saveConfig(projectRoot, updatedWhitelist);
      whitelist = saved.whitelist;
      for (const candidate of candidates) {
        outcomes[candidate.index] = {
          path: candidate.path,
          status: "added",
        };
      }
    } else {
      for (const candidate of candidates) {
        outcomes[candidate.index] = {
          path: candidate.path,
          status: "denied",
          reason: denyReason,
        };
      }
    }
  }

  return {
    action: "add",
    configPath,
    whitelist,
    outcomes: outcomes.filter((outcome): outcome is PathOutcome => outcome !== undefined),
  };
}
