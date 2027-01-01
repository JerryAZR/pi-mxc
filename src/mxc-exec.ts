import type { ContainerRequest } from "@microsoft/mxc-sdk/v1";
import { errorMessage } from "./util.ts";

export interface MxcProcessLike {
  standardOutput: NodeJS.ReadableStream | null;
  standardError: NodeJS.ReadableStream | null;
  wait(): Promise<{ exitCode: number; timedOut: boolean }>;
  kill(): void;
  dispose(): void;
}

export type MxcSpawnFunction = (request: ContainerRequest) => Promise<MxcProcessLike>;

export class MxcLaunchError extends Error {
  constructor(cause: unknown) {
    super(errorMessage(cause));
    this.name = "MxcLaunchError";
  }
}

let cachedSpawn: Promise<MxcSpawnFunction> | undefined;

function loadSpawn(): Promise<MxcSpawnFunction> {
  cachedSpawn ??= import("@microsoft/mxc-sdk/v1").then((module) => module.spawn);
  return cachedSpawn;
}

function streamDone(
  stream: NodeJS.ReadableStream | null,
  onData: (data: Buffer) => void,
): Promise<void> {
  if (stream === null) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      reject(error instanceof Error ? error : new Error(String(error)));
    };

    stream.on("data", (chunk: Buffer | string) => {
      onData(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    stream.once("end", finish);
    stream.once("close", finish);
    stream.once("error", fail);

    const readable = stream as NodeJS.ReadableStream & {
      readableEnded?: boolean;
      destroyed?: boolean;
    };
    if (readable.readableEnded || readable.destroyed) finish();
  });
}

export interface ExecuteMxcRequestOptions {
  onData: (data: Buffer) => void;
  signal?: AbortSignal;
  spawn?: MxcSpawnFunction;
  spawnTimeoutMs?: number;
  onSpawned?: () => void;
}

export interface MxcRequestResult {
  exitCode: number;
  timedOut: boolean;
}

async function spawnWithTimeout(
  spawn: () => Promise<MxcProcessLike>,
  timeoutMs: number | undefined,
): Promise<MxcProcessLike> {
  const spawnPromise = spawn();
  if (timeoutMs === undefined) return spawnPromise;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new Error(`MXC launch timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([spawnPromise, timeoutPromise]);
  } catch (error) {
    if (timedOut) {
      void spawnPromise.then(
        (lateProc) => {
          try {
            lateProc.kill();
          } catch {
            // Process already exited or was disposed.
          }
          try {
            lateProc.dispose();
          } catch {
            // Process already exited or was disposed.
          }
        },
        () => {},
      );
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run an MXC request and manage its process lifecycle. This is transport only:
 * policy building, fallback, and status reporting belong to the caller.
 */
export async function executeMxcRequest(
  request: ContainerRequest,
  options: ExecuteMxcRequestOptions,
): Promise<MxcRequestResult> {
  let proc: MxcProcessLike;
  try {
    const spawn = options.spawn ?? (await loadSpawn());
    proc = await spawnWithTimeout(
      () => spawn(request),
      options.spawnTimeoutMs,
    );
  } catch (error) {
    throw new MxcLaunchError(error);
  }
  options.onSpawned?.();

  const outputDone = Promise.all([
    streamDone(proc.standardOutput, options.onData),
    streamDone(proc.standardError, options.onData),
  ]);

  const onAbort = (): void => {
    try {
      proc.kill();
    } catch {
      // Process already exited or was disposed; the wait result decides.
    }
  };

  if (options.signal !== undefined) {
    if (options.signal.aborted) onAbort();
    else options.signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    const [waitResult] = await Promise.all([proc.wait(), outputDone]);
    return waitResult;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    proc.dispose();
  }
}
