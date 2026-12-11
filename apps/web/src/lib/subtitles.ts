// SPDX-License-Identifier: AGPL-3.0-or-later
// Subtitle timestamps (mirrors the API's SRT/VTT formats).

/** hh:mm:ss,mmm (SRT) or hh:mm:ss.mmm (VTT). */
export function stamp(seconds: number, sep: "," | "."): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(ms % 1000, 3)}`;
}
