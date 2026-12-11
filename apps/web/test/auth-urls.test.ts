// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { isWebUrl, safeNext } from "../src/lib/redirects";

describe("sign-in redirects", () => {
  it("follows only web URLs to an identity provider", () => {
    expect(isWebUrl("https://idp.example.com/authorize?x=1")).toBe(true);
    expect(isWebUrl("http://localhost:9000/auth")).toBe(true);
    expect(isWebUrl("javascript:alert(1)")).toBe(false);
    expect(isWebUrl("JaVaScRiPt:alert(1)")).toBe(false);
    expect(isWebUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isWebUrl("/relative")).toBe(false);
    expect(isWebUrl(undefined)).toBe(false);
  });

  it("returns only to paths on this site after sign-in", () => {
    (globalThis as { window?: unknown }).window = {
      location: { origin: "https://voice.example.com" },
    };
    expect(safeNext("/history?x=1#a")).toBe("/history?x=1#a");
    expect(safeNext("https://evil.example/")).toBe("/");
    expect(safeNext("//evil.example/")).toBe("/");
    expect(safeNext("/.//evil.example")).toBe("/");
    expect(safeNext("/\\evil.example")).toBe("/");
    expect(safeNext("javascript:alert(1)")).toBe("/");
    expect(safeNext(null)).toBe("/");
  });
});
