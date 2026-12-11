// SPDX-License-Identifier: AGPL-3.0-or-later
/** The retention choices: "keep" = until deleted, "0" = keep nothing, otherwise days. */
export const RETENTION = ["keep", "0", "1", "7", "30", "90", "365"] as const;
export type Retention = (typeof RETENTION)[number];

export const toRetention = (days: number | null): Retention => {
  if (days === null) return "keep";
  const value = String(days) as Retention;
  return RETENTION.includes(value) ? value : "keep";
};

export const fromRetention = (value: string): number | null =>
  value === "keep" ? null : Number(value);
