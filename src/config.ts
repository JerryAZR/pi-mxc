import { promises as fs } from "node:fs";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { parse, stringify } from "smol-toml";
import {
  dedupePaths,
  isFullyQualifiedAbsolutePath,
  isSamePath,
  normalizeStoredAbsolutePath,
  pathForFlavor,
} from "./paths.ts";
import { errorMessage } from "./util.ts";
import type { Workspace } from "./workspace.ts";

export const CONFIG_HEADER =
  "# Managed by pi-mxc. Use request_write_access and revoke_write_access to change this file.";
export const CONFIG_VERSION = 1 as const;

export interface MxcConfig {
  version: typeof CONFIG_VERSION;
  whitelist: string[];
}

export type ConfigIssueCode =
  | "read_error"
  | "parse_error"
  | "not_a_table"
  | "unknown_key"
  | "unsupported_version"
  | "invalid_type"
  | "invalid_path"
  | "symlink"
  | "write_error";

export interface ConfigIssue {
  code: ConfigIssueCode;
  message: string;
  key?: string;
  index?: number;
}

export type ConfigReadResult =
  | { ok: true; config: MxcConfig; exists: boolean; path: string }
  | { ok: false; issues: ConfigIssue[]; path: string };

export type ConfigWriteResult =
  | { ok: true; config: MxcConfig; path: string }
  | { ok: false; issues: ConfigIssue[]; path: string };

export function emptyConfig(): MxcConfig {
  return { version: CONFIG_VERSION, whitelist: [] };
}

export function getConfigPath(workspace: Workspace): string {
  return pathForFlavor(workspace.flavor).join(workspace.projectRoot, ".pi-mxc.toml");
}

export function isConfigPath(workspace: Workspace, target: string): boolean {
  return isSamePath(getConfigPath(workspace), target, workspace.flavor);
}

function configPathKindIssue(
  stats: { isSymbolicLink(): boolean; isFile(): boolean },
  configPath: string,
): ConfigIssue | undefined {
  if (stats.isSymbolicLink()) {
    return {
      code: "symlink",
      message: `Config path must not be a symbolic link: ${configPath}`,
    };
  }
  if (!stats.isFile()) {
    return {
      code: "invalid_path",
      message: `Config path must be a regular file: ${configPath}`,
    };
  }
  return undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function serializeConfig(config: MxcConfig): string {
  const body = stringify({ version: config.version, whitelist: config.whitelist });
  return `${CONFIG_HEADER}\n${body.endsWith("\n") ? body : `${body}\n`}`;
}

function normalizeWhitelist(
  workspace: Workspace,
  entries: readonly string[],
): { whitelist: string[]; issues: ConfigIssue[] } {
  const whitelist: string[] = [];
  const issues: ConfigIssue[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (typeof entry !== "string") {
      issues.push({
        code: "invalid_type",
        key: "whitelist",
        index,
        message: `whitelist[${index}] must be a string`,
      });
      continue;
    }
    if (!isFullyQualifiedAbsolutePath(entry, workspace.flavor)) {
      issues.push({
        code: "invalid_path",
        key: "whitelist",
        index,
        message: `whitelist[${index}] must be an absolute path: ${entry}`,
      });
      continue;
    }
    whitelist.push(normalizeStoredAbsolutePath(entry, workspace.flavor));
  }
  return { whitelist: dedupePaths(whitelist, workspace.flavor), issues };
}

function validateConfig(
  workspace: Workspace,
  raw: Record<string, unknown>,
  checkUnknownKeys: boolean,
): { config?: MxcConfig; issues: ConfigIssue[] } {
  const issues: ConfigIssue[] = [];

  if (checkUnknownKeys) {
    for (const key of Object.keys(raw)) {
      if (key !== "version" && key !== "whitelist") {
        issues.push({ code: "unknown_key", key, message: `Unknown config key "${key}"` });
      }
    }
  }

  if (raw.version !== CONFIG_VERSION) {
    issues.push({
      code: "unsupported_version",
      key: "version",
      message: `Config "version" must be ${CONFIG_VERSION} (got ${JSON.stringify(raw.version)})`,
    });
  }

  let whitelist: string[] = [];
  const rawWhitelist = raw.whitelist;
  if (rawWhitelist !== undefined) {
    if (!Array.isArray(rawWhitelist)) {
      issues.push({
        code: "invalid_type",
        key: "whitelist",
        message: 'Config "whitelist" must be an array of absolute paths',
      });
    } else {
      const normalized = normalizeWhitelist(workspace, rawWhitelist);
      whitelist = normalized.whitelist;
      issues.push(...normalized.issues);
    }
  }

  if (issues.length > 0) return { issues };
  return { config: { version: CONFIG_VERSION, whitelist }, issues };
}

/** Read and validate `.pi-mxc.toml`. Invalid config returns structured issues. */
export async function loadConfig(workspace: Workspace): Promise<ConfigReadResult> {
  const configPath = getConfigPath(workspace);
  try {
    const kindIssue = configPathKindIssue(await fs.lstat(configPath), configPath);
    if (kindIssue !== undefined) {
      return { ok: false, issues: [kindIssue], path: configPath };
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return { ok: true, config: emptyConfig(), exists: false, path: configPath };
    }
    return {
      ok: false,
      issues: [{ code: "read_error", message: `Failed to inspect ${configPath}: ${errorMessage(error)}` }],
      path: configPath,
    };
  }

  let text: string;
  try {
    text = await fs.readFile(configPath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return { ok: true, config: emptyConfig(), exists: false, path: configPath };
    }
    return {
      ok: false,
      issues: [{ code: "read_error", message: `Failed to read ${configPath}: ${errorMessage(error)}` }],
      path: configPath,
    };
  }

  const fail = (issues: ConfigIssue[]): ConfigReadResult => ({ ok: false, issues, path: configPath });

  let raw: unknown;
  try {
    raw = parse(text);
  } catch (error) {
    return fail([
      { code: "parse_error", message: `Invalid TOML in ${configPath}: ${errorMessage(error)}` },
    ]);
  }

  if (!isPlainObject(raw)) {
    return fail([{ code: "not_a_table", message: `Invalid config in ${configPath}: expected a table` }]);
  }

  const validation = validateConfig(workspace, raw, true);
  if (validation.config === undefined) return fail(validation.issues);
  return { ok: true, config: validation.config, exists: true, path: configPath };
}

async function writeConfigUnlocked(
  workspace: Workspace,
  config: MxcConfig,
): Promise<ConfigWriteResult> {
  const configPath = getConfigPath(workspace);
  const validation = validateConfig(
    workspace,
    { version: config.version, whitelist: config.whitelist },
    false,
  );
  if (validation.config === undefined) {
    return { ok: false, issues: validation.issues, path: configPath };
  }

  const nextConfig = validation.config;

  try {
    const kindIssue = configPathKindIssue(await fs.lstat(configPath), configPath);
    if (kindIssue !== undefined) {
      return { ok: false, issues: [kindIssue], path: configPath };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
      return {
        ok: false,
        issues: [{ code: "write_error", message: `Failed to inspect ${configPath}: ${errorMessage(error)}` }],
        path: configPath,
      };
    }
  }

  try {
    await fs.writeFile(configPath, serializeConfig(nextConfig), "utf8");
  } catch (error) {
    return {
      ok: false,
      issues: [{ code: "write_error", message: `Failed to write ${configPath}: ${errorMessage(error)}` }],
      path: configPath,
    };
  }

  return { ok: true, config: nextConfig, path: configPath };
}

/** Persist a config under the shared file mutation lock. */
export async function saveConfig(
  workspace: Workspace,
  config: MxcConfig,
): Promise<ConfigWriteResult> {
  const configPath = getConfigPath(workspace);
  return withFileMutationQueue(configPath, () => writeConfigUnlocked(workspace, config));
}

/**
 * Materialize an empty config when none exists so the sandboxed shell can
 * receive the config path as an existing read-only mount. Exclusive creation
 * leaves any existing file untouched without reading it first.
 */
export async function ensureConfigExists(
  workspace: Workspace,
): Promise<ConfigIssue[]> {
  const configPath = getConfigPath(workspace);
  return withFileMutationQueue(configPath, async () => {
    try {
      await fs.writeFile(configPath, serializeConfig(emptyConfig()), {
        encoding: "utf8",
        flag: "wx",
      });
      return [];
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === "EEXIST") {
        return [];
      }
      return [
        {
          code: "write_error",
          message: `Failed to initialize ${configPath}: ${errorMessage(error)}`,
        },
      ];
    }
  });
}

/**
 * Load, mutate, and save a config under the shared file mutation lock.
 * Return `null` from `mutate` to skip writing.
 */
export async function updateConfig(
  workspace: Workspace,
  mutate: (current: MxcConfig) => MxcConfig | null,
): Promise<ConfigWriteResult> {
  const configPath = getConfigPath(workspace);
  return withFileMutationQueue(configPath, async () => {
    const loaded = await loadConfig(workspace);
    if (!loaded.ok) return { ok: false, issues: loaded.issues, path: loaded.path };
    const next = mutate(loaded.config);
    if (next === null) return { ok: true, config: loaded.config, path: loaded.path };
    return writeConfigUnlocked(workspace, next);
  });
}
