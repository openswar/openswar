// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import en from "../../../packages/i18n/messages/en.json";
import hi from "../../../packages/i18n/messages/hi.json";
import { CHOICES, eventKey, shortUrl } from "../src/components/developers/webhooks";

describe("webhooks", () => {
  it("shortens URLs for display", () => {
    expect(shortUrl("https://hooks.example.com/swar?x=1")).toBe("hooks.example.com/swar");
    expect(shortUrl("http://10.0.0.5:8080/")).toBe("10.0.0.5:8080");
    expect(shortUrl("not a url")).toBe("not a url");
    expect(["audit.*", "*", "webhook.test"].map(eventKey)).toEqual([
      "audit_all",
      "all",
      "webhook_test",
    ]);
  });

  it("has labels and hints for every offered event in each language", () => {
    for (const messages of [en, hi]) {
      for (const event of CHOICES) {
        const key = eventKey(event) as keyof typeof messages.webhooks.eventHints;
        expect(messages.webhooks.eventNames[key]).toBeTruthy();
        expect(messages.webhooks.eventHints[key]).toBeTruthy();
      }
    }
  });
});
