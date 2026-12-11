// SPDX-License-Identifier: AGPL-3.0-or-later

const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
]);

/** True for errors that mean "the other service is not up yet", including wrapped ones. */
export function isNetworkError(error: unknown): boolean {
  for (
    let e = error as { code?: unknown; cause?: unknown } | undefined, depth = 0;
    e && depth < 4;
    depth++
  ) {
    if (typeof e.code === "string" && NETWORK_CODES.has(e.code)) return true;
    e = e.cause as typeof e;
  }
  return false;
}

/**
 * Runs `fn` until it succeeds, waiting `delayMs` (doubling, at most `maxDelayMs`) between tries.
 * Errors that `retryIf` rejects, and the last error, are thrown.
 */
export async function retry<T>(
  fn: () => Promise<T>,
  opts: {
    attempts: number;
    delayMs: number;
    maxDelayMs?: number;
    retryIf?: (error: unknown) => boolean;
    onRetry?: (error: unknown, attempt: number) => void;
  },
): Promise<T> {
  let delay = opts.delayMs;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (attempt >= opts.attempts || !(opts.retryIf ?? (() => true))(error)) throw error;
      opts.onRetry?.(error, attempt);
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, opts.maxDelayMs ?? delay * 2);
    }
  }
}
