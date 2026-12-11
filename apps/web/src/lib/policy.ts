// SPDX-License-Identifier: AGPL-3.0-or-later
export interface PolicyValues {
  engine_allowlist: string[] | null;
  cloud_history: boolean;
  context_awareness: boolean;
  notes: boolean;
  transforms: boolean;
  mute: boolean;
  app_blocklist: string[];
  training_lock: boolean;
}

/** Switches shown as "allow this feature"; each maps to a policy field. */
export const FEATURES = [
  "cloud_history",
  "context_awareness",
  "notes",
  "transforms",
  "mute",
] as const;

/** Names separated by commas or line breaks: trimmed, no blanks, no repeats. */
export function parseList(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

export const listText = (items: readonly string[] | null): string => (items ?? []).join("\n");

/** An empty allowlist box means "any engine", not "none". */
export const allowlistOf = (text: string): string[] | null => {
  const list = parseList(text);
  return list.length ? list : null;
};
