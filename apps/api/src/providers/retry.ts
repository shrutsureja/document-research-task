/**
 * Retries for rate limits and overload (429, 503), for providers with low free-tier limits.
 * Honours the delay the API asks for when it gives one, otherwise backs off exponentially
 * with jitter. Any other error is thrown at once: a bad key or a bad request won't get better.
 */
export interface RetryPolicy {
  attempts: number;
  baseMs: number;
  maxMs: number;
}

/** For ingestion: nobody is waiting on the page, so keep going through per-minute limits. */
export const BACKGROUND_RETRY: RetryPolicy = { attempts: 8, baseMs: 2_000, maxMs: 65_000 };
/** For a question someone is waiting on: a few quick tries, then a clear error. */
export const INTERACTIVE_RETRY: RetryPolicy = { attempts: 3, baseMs: 1_000, maxMs: 10_000 };

export interface RetryDecision {
  retry: boolean;
  /** The delay the API asked for, when it said. */
  delayMs?: number;
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  classify: (err: unknown) => RetryDecision,
  policy: RetryPolicy,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      const decision = classify(err);
      if (!decision.retry || attempt >= policy.attempts) throw err;
      const backoff = Math.min(policy.maxMs, policy.baseMs * 2 ** (attempt - 1));
      const wait = decision.delayMs !== undefined ? Math.min(policy.maxMs, decision.delayMs) : backoff * (0.5 + Math.random() / 2);
      await sleep(wait);
    }
  }
}

/** Reads a retry delay like "37s" or "1.5s" from a Google RPC error message (RetryInfo). */
export function googleRetryDelayMs(message: string): number | undefined {
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(message);
  return m?.[1] === undefined ? undefined : Math.ceil(Number(m[1]) * 1000);
}
