// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { isNetworkError, retry } from "../src/lib/retry.js";

const refused = () => Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });

describe("retry", () => {
  it("retries network errors until the service is up", async () => {
    let calls = 0;
    const seen: number[] = [];
    const value = await retry(
      async () => {
        calls++;
        if (calls < 3) throw refused();
        return "ok";
      },
      { attempts: 5, delayMs: 1, retryIf: isNetworkError, onRetry: (_, n) => seen.push(n) },
    );
    expect(value).toBe("ok");
    expect(seen).toEqual([1, 2]);
  });

  it("gives up after the last attempt and on other errors", async () => {
    let calls = 0;
    await expect(
      retry(
        async () => {
          calls++;
          throw refused();
        },
        { attempts: 3, delayMs: 1, retryIf: isNetworkError },
      ),
    ).rejects.toThrow("ECONNREFUSED");
    expect(calls).toBe(3);

    calls = 0;
    await expect(
      retry(
        async () => {
          calls++;
          throw new Error("AccessDenied");
        },
        { attempts: 3, delayMs: 1, retryIf: isNetworkError },
      ),
    ).rejects.toThrow("AccessDenied");
    expect(calls).toBe(1);
  });

  it("recognises wrapped network errors", () => {
    expect(isNetworkError(new Error("x", { cause: refused() }))).toBe(true);
    expect(isNetworkError(new Error("plain"))).toBe(false);
  });
});
