// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { fromRetention, RETENTION, toRetention } from "../src/lib/retention";

describe("retention choices", () => {
  it("maps API values to choices and back", () => {
    expect(toRetention(null)).toBe("keep");
    expect(toRetention(0)).toBe("0");
    expect(toRetention(30)).toBe("30");
    // A value set through the API that the menu does not offer falls back to "keep".
    expect(toRetention(45)).toBe("keep");
    expect(fromRetention("keep")).toBeNull();
    expect(fromRetention("0")).toBe(0);
    expect(fromRetention("365")).toBe(365);
    for (const r of RETENTION) expect(toRetention(fromRetention(r))).toBe(r);
  });
});
