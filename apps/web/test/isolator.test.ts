// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { isolatedName, STRENGTHS } from "../src/components/isolator/isolator";

describe("isolator", () => {
  it("names the download after the source", () => {
    expect(isolatedName("interview.m4a", "mp3")).toBe("interview (isolated).mp3");
    expect(isolatedName("take.2.final.wav", "flac")).toBe("take.2.final (isolated).flac");
    expect(isolatedName(".wav", "wav")).toBe("audio (isolated).wav");
  });

  it("maps presets to limits the API accepts", () => {
    for (const limit of Object.values(STRENGTHS)) {
      expect(limit).toBeGreaterThanOrEqual(0);
      expect(limit).toBeLessThanOrEqual(60);
    }
    expect(STRENGTHS.max).toBe(0);
  });
});
