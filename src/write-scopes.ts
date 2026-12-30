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
  /** Covering scopes when the target was already covered; empty when added. */
  readonly coverage: readonly ScopeCoverage[];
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
  readonly coverage: readonly ScopeCoverage[];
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
  findCoverage(target: string): ScopeCoverage[];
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

  const findCoverage = (rawTarget: string): ScopeCoverage[] => {
    const target = normalize(rawTarget);
    const coverage: ScopeCoverage[] = [];
    const addCoverage = (
      scope: string,
      kind: ScopeKind,
    ): void => {
      if (!isPathWithin(scope, target, flavor)) return;
      coverage.push({
        scope,
        kind,
        relation: isSamePath(scope, target, flavor) ? "exact" : "ancestor",
      });
    };

    for (const root of defaultRoots) addCoverage(root, "default");
    for (const scope of scopes) addCoverage(scope, "grant");
    return coverage;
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
    if (coverage.length > 0) {
      return { status: "already_covered", coverage, removedScopes: [] };
    }

    const removedScopes = findDescendantScopes(target);
    if (removedScopes.length > 0) {
      const removedKeys = new Set(removedScopes);
      scopes = scopes.filter((scope) => !removedKeys.has(scope));
    }
    scopes.push(target);
    return { status: "added", coverage: [], removedScopes };
  };

  const removeScope = (rawTarget: string): RemoveScopeResult => {
    const target = normalize(rawTarget);
    const coverage = findCoverage(target);
    const defaultCoverage = coverage.filter((entry) => entry.kind === "default");
    if (defaultCoverage.length > 0) {
      return {
        status: "covered_by_default",
        coverage,
        removedScopes: [],
        remainingDefaultRoots: [],
      };
    }

    const ancestorCoverage = coverage.filter(
      (entry) => entry.kind === "grant" && entry.relation === "ancestor",
    );
    if (ancestorCoverage.length > 0) {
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
      coverage: [],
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
