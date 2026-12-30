export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function cleanEnvironment(
  environment: NodeJS.ProcessEnv,
): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(environment)) {
    if (typeof value === "string") cleaned[key] = value;
  }
  return cleaned;
}
