import { promises as fs } from "node:fs";
import path from "node:path";
import { parse } from "smol-toml";
import {
  dedupePaths,
  isFullyQualifiedAbsolutePath,
  normalizeStoredAbsolutePath,
} from "./paths.ts";

export const CONFIG_RELATIVE_PATH = path.join(".pi", "mxc-config.toml");
export const CONFIG_HEADER =
  "# Managed by pi-mxc. Use the edit_permissions tool to change this file.";
export const CONFIG_VERSION = 1 as const;

export interface MxcConfig {
  version: typeof CONFIG_VERSION;
  whitelist: string[];
}

export interface ConfigLoadResult {
  config: MxcConfig;
  errors: string[];
  exists: boolean;
  path: string;
}

export function emptyConfig(): MxcConfig {
  return { version: CONFIG_VERSION, whitelist: [] };
}

export function getConfigPath(projectRoot: string): string {
  return path.join(projectRoot, CONFIG_RELATIVE_PATH);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function tomlString(value: string): string {
  // JSON basic-string escaping is valid TOML for the characters that matter here.
  return JSON.stringify(value).replace(/\u007f/g, "\\u007F");
}

export function serializeConfig(config: MxcConfig): string {
  const lines: string[] = [CONFIG_HEADER, `version = ${config.version}`];
  if (config.whitelist.length === 0) {
    lines.push("whitelist = []");
  } else {
    lines.push("whitelist = [");
    for (const entry of config.whitelist) {
      lines.push(`  ${tomlString(entry)},`);
    }
    lines.push("]");
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Read and validate `.pi/mxc-config.toml`.
 * Any parse or validation error fails safe with an empty whitelist and reports errors.
 */
export async function loadConfig(projectRoot: string): Promise<ConfigLoadResult> {
  const configPath = getConfigPath(projectRoot);
  let text: string;
  try {
    text = await fs.readFile(configPath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return { config: emptyConfig(), errors: [], exists: false, path: configPath };
    }
    return {
      config: emptyConfig(),
      errors: [`Failed to read ${configPath}: ${errorMessage(error)}`],
      exists: false,
      path: configPath,
    };
  }

  const fail = (errors: string[]): ConfigLoadResult => ({
    config: emptyConfig(),
    errors,
    exists: true,
    path: configPath,
  });

  let raw: unknown;
  try {
    raw = parse(text);
  } catch (error) {
    return fail([`Invalid TOML in ${configPath}: ${errorMessage(error)}`]);
  }

  if (!isPlainObject(raw)) {
    return fail([`Invalid config in ${configPath}: expected a TOML table`]);
  }

  const errors: string[] = [];
  for (const key of Object.keys(raw)) {
    if (key !== "version" && key !== "whitelist") {
      errors.push(`Unknown config key "${key}" in ${configPath}`);
    }
  }

  if (raw.version !== CONFIG_VERSION) {
    errors.push(
      `Config "version" must be ${CONFIG_VERSION} in ${configPath} (got ${JSON.stringify(raw.version)})`,
    );
  }

  const whitelist: string[] = [];
  const rawWhitelist = raw.whitelist;
  if (rawWhitelist !== undefined) {
    if (!Array.isArray(rawWhitelist)) {
      errors.push(`Config "whitelist" must be an array of absolute paths in ${configPath}`);
    } else {
      for (let index = 0; index < rawWhitelist.length; index += 1) {
        const entry = rawWhitelist[index];
        if (typeof entry !== "string") {
          errors.push(`whitelist[${index}] must be a string in ${configPath}`);
          continue;
        }
        if (!isFullyQualifiedAbsolutePath(entry)) {
          errors.push(`whitelist[${index}] must be an absolute path: ${entry}`);
          continue;
        }
        whitelist.push(normalizeStoredAbsolutePath(entry));
      }
    }
  }

  if (errors.length > 0) return fail(errors);

  return {
    config: { version: CONFIG_VERSION, whitelist: dedupePaths(whitelist) },
    errors: [],
    exists: true,
    path: configPath,
  };
}

/** Persist the whitelist, preserving normalized absolute paths and deduping them. */
export async function saveConfig(projectRoot: string, whitelist: readonly string[]): Promise<MxcConfig> {
  const configPath = getConfigPath(projectRoot);
  const normalized = dedupePaths(
    whitelist.map((entry) => {
      if (!isFullyQualifiedAbsolutePath(entry)) {
        throw new Error(`Cannot store non-absolute whitelist path: ${entry}`);
      }
      return normalizeStoredAbsolutePath(entry);
    }),
  );
  const config: MxcConfig = { version: CONFIG_VERSION, whitelist: normalized };
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(configPath, serializeConfig(config), "utf8");
  return config;
}
