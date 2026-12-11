// SPDX-License-Identifier: AGPL-3.0-or-later
import Link from "next/link";

/** Wordmark: a waveform glyph in the accent colour plus the product name. */
export function Brand({ name }: { name: string }) {
  return (
    <Link href="/" className="flex items-center gap-2 px-2 py-1 font-semibold tracking-tight">
      <svg viewBox="0 0 24 24" className="size-6" aria-hidden>
        <rect width="24" height="24" rx="7" className="fill-ink" />
        {[
          [6, 10, 14],
          [9.5, 7, 17],
          [13, 9, 15],
          [16.5, 6, 18],
        ].map(([x, y1, y2]) => (
          <line
            key={x}
            x1={x}
            x2={x}
            y1={y1}
            y2={y2}
            strokeWidth="2"
            strokeLinecap="round"
            className="stroke-accent"
          />
        ))}
      </svg>
      <span>{name}</span>
    </Link>
  );
}
