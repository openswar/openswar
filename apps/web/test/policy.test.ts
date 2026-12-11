// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { allowlistOf, listText, parseList } from "../src/lib/policy";

describe("policy lists", () => {
  it("splits on commas and lines, trims and removes repeats", () => {
    expect(parseList(" a, b\nb\n\n c ")).toEqual(["a", "b", "c"]);
    expect(parseList("")).toEqual([]);
  });

  it("treats an empty allowlist as no limit", () => {
    expect(allowlistOf("  \n")).toBeNull();
    expect(allowlistOf("kokoro-82m")).toEqual(["kokoro-82m"]);
    expect(listText(null)).toBe("");
    expect(listText(["a", "b"])).toBe("a\nb");
  });
});
