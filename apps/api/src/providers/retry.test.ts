import { describe, expect, it } from "vitest";
import { googleRetryDelayMs, withRetry } from "./retry";

const policy = { attempts: 4, baseMs: 100, maxMs: 1_000 };

describe("withRetry", () => {
  it("retries retryable errors, honours the requested delay, and returns the first success", async () => {
    const waits: number[] = [];
    let calls = 0;
    const out = await withRetry(
      () => {
        calls++;
        return calls < 3 ? Promise.reject(new Error(calls === 1 ? "busy" : "slow down")) : Promise.resolve("ok");
      },
      (err) => (err instanceof Error && err.message === "slow down" ? { retry: true, delayMs: 700 } : { retry: true }),
      policy,
      (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    );
    expect(out).toBe("ok");
    expect(calls).toBe(3);
    expect(waits[0]).toBeGreaterThanOrEqual(50);
    expect(waits[0]).toBeLessThanOrEqual(100);
    expect(waits[1]).toBe(700);
  });

  it("gives up after the last attempt, and never retries a non-retryable error", async () => {
    let calls = 0;
    const always = (): Promise<never> => {
      calls++;
      return Promise.reject(new Error("x"));
    };
    await expect(withRetry(always, () => ({ retry: true }), policy, () => Promise.resolve())).rejects.toThrow("x");
    expect(calls).toBe(4);
    calls = 0;
    await expect(withRetry(always, () => ({ retry: false }), policy, () => Promise.resolve())).rejects.toThrow("x");
    expect(calls).toBe(1);
  });

  it("caps a requested delay at the policy maximum", async () => {
    const waits: number[] = [];
    let calls = 0;
    await withRetry(
      () => (++calls === 1 ? Promise.reject(new Error("x")) : Promise.resolve(1)),
      () => ({ retry: true, delayMs: 90_000 }),
      policy,
      (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    );
    expect(waits).toEqual([1_000]);
  });
});

describe("googleRetryDelayMs", () => {
  it("reads RetryInfo's retryDelay from an error message", () => {
    const msg = '{"error":{"code":429,"details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"37s"}]}}';
    expect(googleRetryDelayMs(msg)).toBe(37_000);
    expect(googleRetryDelayMs('"retryDelay": "1.5s"')).toBe(1_500);
    expect(googleRetryDelayMs("quota exceeded")).toBeUndefined();
  });
});
