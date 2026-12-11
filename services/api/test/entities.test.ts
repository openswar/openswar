// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
  detectEntities,
  EntityModelMissingError,
  entityTimes,
  findEntities,
  namesTypes,
  parseEntityTypes,
  redactText,
  redactWords,
  verhoeff,
  wordSpans,
} from "../src/lib/entities.js";

const types = (text: string) => detectEntities(text).map((e) => [e.type, e.text]);

describe("detectEntities", () => {
  it("finds emails, URLs and UPI ids", () => {
    expect(
      types("Mail a.b+x@example.co.in or see https://swar.dev/docs. Pay ravi.k@okicici now"),
    ).toEqual([
      ["email", "a.b+x@example.co.in"],
      ["url", "https://swar.dev/docs"],
      ["upi", "ravi.k@okicici"],
    ]);
  });

  it("finds spoken emails", () => {
    expect(types("email ravi at example.com or priya.s at mail dot co dot in")).toEqual([
      ["email", "ravi at example.com"],
      ["email", "priya.s at mail dot co dot in"],
    ]);
    expect(types("We met at noon.")).toEqual([]);
    expect(types("Email ravi at example.com.")).toEqual([["email", "ravi at example.com"]]);
    expect(types("email Ravi at example, com.")).toEqual([["email", "Ravi at example, com"]]);
    expect(types("I work at Google, in Mumbai.")).toEqual([]);
  });

  it("validates card numbers with Luhn", () => {
    expect(types("card 4111 1111 1111 1111 ok")).toEqual([["credit_card", "4111 1111 1111 1111"]]);
    expect(types("card 4111 1111 1111 1112 no")).not.toContainEqual([
      "credit_card",
      "4111 1111 1111 1112",
    ]);
  });

  it("validates Aadhaar with Verhoeff", () => {
    expect(verhoeff("2363")).toBe(true);
    expect(verhoeff("2364")).toBe(false);
    // 23412341234 + check digit
    const base = "23412341234";
    const check = [...Array(10).keys()].find((d) => verhoeff(base + d));
    const aadhaar = `${base.slice(0, 4)} ${base.slice(4, 8)} ${base.slice(8)}${check}`;
    expect(types(`Aadhaar ${aadhaar}.`)).toEqual([["aadhaar", aadhaar]]);
    const wrong = aadhaar.slice(0, -1) + String(((check ?? 0) + 1) % 10);
    expect(types(`Aadhaar ${wrong}.`).map((t) => t[0])).not.toContain("aadhaar");
  });

  it("finds phone numbers but not bare numbers", () => {
    expect(types("Call +91 98765 43210 or 9876543210 or (415) 555-0134.")).toEqual([
      ["phone", "+91 98765 43210"],
      ["phone", "9876543210"],
      ["phone", "(415) 555-0134"],
    ]);
    expect(types("Order 12345678 shipped in 2026.")).toEqual([]);
    // As speech recognizers write it.
    expect(types("My number is 98,765, 43,210.")).toEqual([["phone", "98,765, 43,210"]]);
    expect(types("Scores were 100, 200, 300 and 4,000.")).toEqual([]);
  });

  it("finds PAN, IFSC and IP addresses", () => {
    expect(types("PAN ABCPE1234F, IFSC HDFC0001234, host 192.168.1.20, not 999.1.1.1")).toEqual([
      ["pan", "ABCPE1234F"],
      ["ifsc", "HDFC0001234"],
      ["ip_address", "192.168.1.20"],
    ]);
  });

  it("filters by type and redacts", () => {
    const text = "Write to me@x.io or call 9876543210.";
    const only = detectEntities(text, new Set(["phone"]));
    expect(only.map((e) => e.type)).toEqual(["phone"]);
    expect(redactText(text, detectEntities(text))).toBe("Write to [EMAIL] or call [PHONE].");
  });
});

describe("parseEntityTypes", () => {
  it("parses lists and rejects unknown types", () => {
    expect(parseEntityTypes([])).toBeNull();
    expect(parseEntityTypes(["all"])?.size).toBe(11);
    expect([...(parseEntityTypes(["email, phone"]) ?? [])]).toEqual(["email", "phone"]);
    expect(() => parseEntityTypes(["ssn"])).toThrow(/Unknown entity types: ssn/);
  });
});

describe("findEntities", () => {
  const model = (available: boolean, found: { label: string; start: number; end: number }[]) => {
    const calls: string[][] = [];
    return {
      calls,
      recognizeEntities: async (_text: string, labels: string[]) => {
        calls.push(labels);
        return { available, entities: found.map((f) => ({ ...f, score: 0.9 })) };
      },
    };
  };

  it("adds names and addresses from the model, converting code points to UTF-16", async () => {
    // "🙂" is one code point but two UTF-16 units: the model's offsets must be shifted.
    const text = "🙂 Asha Rao lives at 12 MG Road, mail asha@rao.in";
    const m = model(true, [
      { label: "person", start: 2, end: 10 },
      { label: "address", start: 20, end: 30 },
    ]);
    const { entities, skipped } = await findEntities(text, null, m, false);
    expect(entities.map((e) => [e.type, e.text])).toEqual([
      ["person", "Asha Rao"],
      ["address", "12 MG Road"],
      ["email", "asha@rao.in"],
    ]);
    expect(skipped).toEqual([]);
    expect(m.calls).toEqual([["person", "address"]]);
  });

  it("lets pattern matches win over overlapping model matches", async () => {
    const text = "mail asha@rao.in";
    const m = model(true, [{ label: "person", start: 5, end: 9 }]);
    const { entities } = await findEntities(text, null, m, false);
    expect(entities.map((e) => e.type)).toEqual(["email"]);
  });

  it("asks the model only for model types that were wanted", async () => {
    const m = model(true, []);
    await findEntities("Call 98765 43210", new Set(["phone"]), m, true);
    expect(m.calls).toEqual([]);
    await findEntities("Asha", new Set(["phone", "person"]), m, true);
    expect(m.calls).toEqual([["person"]]);
  });

  it("skips model types without a model, or fails when they were asked for by name", async () => {
    const m = model(false, []);
    const loose = await findEntities("Asha, 98765 43210", null, m, false);
    expect(loose.skipped).toEqual(["person", "address"]);
    expect(loose.entities.map((e) => e.type)).toEqual(["phone"]);
    await expect(findEntities("Asha", new Set(["person"]), m, true)).rejects.toBeInstanceOf(
      EntityModelMissingError,
    );
    expect(namesTypes(["person,phone"])).toBe(true);
    expect(namesTypes(["all"])).toBe(false);
  });
});

describe("word timing", () => {
  const text = "Call 98765 43210 now";
  const words = [
    { word: " Call", start: 0, end: 0.4 },
    { word: " 98765", start: 0.4, end: 1.0 },
    { word: " 43210", start: 1.0, end: 1.6 },
    { word: " now", start: 1.6, end: 2.0 },
  ];
  it("maps entities to times and redacts words", () => {
    const entities = detectEntities(text);
    const spans = wordSpans(text, words);
    expect(entityTimes(entities[0]!, words, spans)).toEqual({ start: 0.4, end: 1.6 });
    expect(redactWords(words, spans, entities)).toEqual([
      { word: " Call", start: 0, end: 0.4 },
      { word: " [PHONE]", start: 0.4, end: 1.6 },
      { word: " now", start: 1.6, end: 2.0 },
    ]);
  });
});
