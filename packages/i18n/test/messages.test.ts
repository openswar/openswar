// SPDX-License-Identifier: Apache-2.0
import { createTranslator } from "use-intl/core";
import { describe, expect, it } from "vitest";
import { getMessages, LOCALES, type Locale, negotiateLocale } from "../src/index";

function leafKeys(obj: object, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === "object" ? leafKeys(v, `${prefix}${k}.`) : [`${prefix}${k}`],
  );
}

const locales = Object.keys(LOCALES) as Locale[];
const sourceKeys = leafKeys(getMessages("en")).sort();

describe.each(locales)("%s catalogue", (locale) => {
  it("has exactly the source keys", () => {
    expect(leafKeys(getMessages(locale)).sort()).toEqual(sourceKeys);
  });

  it("parses every message as ICU and has no empty strings", () => {
    const errors: string[] = [];
    const t = createTranslator({
      locale,
      messages: getMessages(locale),
      onError: (e) => errors.push(e.message),
    });
    const raw = (key: string) =>
      key
        .split(".")
        .reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], getMessages(locale));
    for (const key of sourceKeys) {
      const message = String(raw(key));
      const args = Object.fromEntries([
        // Plain and typed arguments ({name}, {count, number}); 1 formats as either.
        ...[...message.matchAll(/\{(\w+)\s*[,}]/g)].map((m) => [m[1], 1]),
        // Rich-text tags such as <key>…</key> get a pass-through renderer.
        ...[...message.matchAll(/<(\w+)>/g)].map((m) => [m[1], (chunks: string) => chunks]),
      ]);
      expect(t(key as never, args as never).trim(), key).not.toBe("");
    }
    expect(errors).toEqual([]);
  });
});

describe("negotiateLocale", () => {
  it.each([
    [null, "en"],
    ["hi-IN,hi;q=0.9,en;q=0.8", "hi"],
    ["fr-FR,en;q=0.5", "en"],
    ["en;q=0.2,hi;q=0.8", "hi"],
    ["de", "en"],
  ])("%s -> %s", (header, expected) => {
    expect(negotiateLocale(header)).toBe(expected);
  });
});
