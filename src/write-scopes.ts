import {
  dedupePaths,
  isPathWithin,
  isSamePath,
  normalizeStoredAbsolutePath,
  type PathFlavor,
} from "./paths.ts";
import type { Workspace } from "./workspace.ts";

export type ScopeKind = "default" | "grant";
export type ScopeRelation = "exact" | "ancestor";

export interface ScopeCoverage {
  readonly scope: string;
  readonly kind: ScopeKind;
  readonly relation: ScopeRelation;
}

export type AddScopeStatus = "added" | "already_covered";

export interface AddScopeResult {
  readonly status: AddScopeStatus;
  /** Covering scope when the target was already covered. */
  readonly coverage?: ScopeCoverage;
  /** Strictly descendant scopes removed because the new scope subsumes them. */
  readonly removedScopes: readonly string[];
}

export type RemoveScopeStatus =
  | "removed"
  | "already_removed"
  | "covered_by_ancestor"
  | "covered_by_default";

export interface RemoveScopeResult {
  readonly status: RemoveScopeStatus;
  /** Blocking coverage when status is covered_by_ancestor/covered_by_default. */
  readonly coverage?: ScopeCoverage;
  /** Scopes removed at or below the target. */
  readonly removedScopes: readonly string[];
  /** Default writable roots strictly below the target that remain writable. */
  readonly remainingDefaultRoots: readonly string[];
}

export interface WriteScopeSet {
  readonly workspace: Workspace;
  readonly defaultRoots: readonly string[];
  /** Canonical persistent writable scopes (no duplicates or nested scopes). */
  readonly scopes: readonly string[];
  /**
   * Resolve the covering default/grant scope. Defaults take priority; because
   * scopes form an antichain, at most one grant can cover the target.
   */
  findCoverage(target: string): ScopeCoverage | undefined;
  findDescendantScopes(target: string): string[];
  addScope(target: string): AddScopeResult;
  removeScope(target: string): RemoveScopeResult;
}

/**
 * Canonical in-memory view of persistent write scopes plus default writable
 * roots. Persistent scopes are kept as a flat antichain: entries covered by
 * defaults or by a broader grant are not stored, and adding a broader scope
 * subsumes its strict descendants.
 */
export function createWriteScopeSet(
  workspace: Workspace,
  rawScopes: readonly string[] = [],
): WriteScopeSet {
  const flavor: PathFlavor = workspace.flavor;
  const defaultRoots = dedupePaths([workspace.projectRoot, workspace.tmpDir], flavor);
  let scopes: string[] = [];

  const normalize = (value: string): string =>
    normalizeStoredAbsolutePath(value, flavor);

  const findCoverage = (rawTarget: string): ScopeCoverage | undefined => {
    const target = normalize(rawTarget);
    const match = (scope: string, kind: ScopeKind): ScopeCoverage | undefined => {
      if (!isPathWithin(scope, target, flavor)) return undefined;
      return {
        scope,
        kind,
        relation: isSamePath(scope, target, flavor) ? "exact" : "ancestor",
      };
    };

    for (const root of defaultRoots) {
      const coverage = match(root, "default");
      if (coverage !== undefined) return coverage;
    }
    for (const scope of scopes) {
      const coverage = match(scope, "grant");
      if (coverage !== undefined) return coverage;
    }
    return undefined;
  };

  const findDescendantScopes = (rawTarget: string): string[] => {
    const target = normalize(rawTarget);
    return scopes.filter(
      (scope) =>
        !isSamePath(scope, target, flavor) && isPathWithin(target, scope, flavor),
    );
  };

  const addScope = (rawTarget: string): AddScopeResult => {
    const target = normalize(rawTarget);
    const coverage = findCoverage(target);
    if (coverage !== undefined) {
      return { status: "already_covered", coverage, removedScopes: [] };
    }

    const removedScopes = findDescendantScopes(target);
    if (removedScopes.length > 0) {
      const removedKeys = new Set(removedScopes);
      scopes = scopes.filter((scope) => !removedKeys.has(scope));
    }
    scopes.push(target);
    return { status: "added", removedScopes };
  };

  const removeScope = (rawTarget: string): RemoveScopeResult => {
    const target = normalize(rawTarget);
    const coverage = findCoverage(target);
    if (coverage?.kind === "default") {
      return {
        status: "covered_by_default",
        coverage,
        removedScopes: [],
        remainingDefaultRoots: [],
      };
    }
    if (coverage?.kind === "grant" && coverage.relation === "ancestor") {
      return {
        status: "covered_by_ancestor",
        coverage,
        removedScopes: [],
        remainingDefaultRoots: [],
      };
    }

    const removedScopes = scopes.filter((scope) =>
      isPathWithin(target, scope, flavor),
    );
    if (removedScopes.length > 0) {
      const removedKeys = new Set(removedScopes);
      scopes = scopes.filter((scope) => !removedKeys.has(scope));
    }

    const remainingDefaultRoots = defaultRoots.filter(
      (root) =>
        !isSamePath(root, target, flavor) && isPathWithin(target, root, flavor),
    );

    return {
      status: removedScopes.length > 0 ? "removed" : "already_removed",
      removedScopes,
      remainingDefaultRoots,
    };
  };

  const set: WriteScopeSet = {
    workspace,
    defaultRoots,
    get scopes() {
      return [...scopes];
    },
    findCoverage,
    findDescendantScopes,
    addScope,
    removeScope,
  };

  for (const rawScope of rawScopes) {
    set.addScope(rawScope);
  }
  return set;
}
