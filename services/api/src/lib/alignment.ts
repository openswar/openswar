// SPDX-License-Identifier: AGPL-3.0-or-later
// Forced alignment: maps the words of a known text onto recognized words with timings.
//
// A banded Needleman-Wunsch alignment where one text word may match up to four consecutive
// recognized words (recognizers split "98,765" or "ravi@example.com" into pieces). Text words
// left unmatched get times interpolated between their matched neighbours.

export interface TimedWord {
  word: string;
  start: number;
  end: number;
}

export interface AlignedWord {
  text: string;
  start: number;
  end: number;
  /** 0 = matched exactly, 1 = not heard (time interpolated). */
  loss: number;
}

export interface AlignedChar {
  text: string;
  start: number;
  end: number;
}

export interface Alignment {
  words: AlignedWord[];
  characters: AlignedChar[];
  /** Mean word loss. */
  loss: number;
}

const MAX_SPAN = 4;
const GAP = -0.4;

export const normalizeToken = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (cur[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length] ?? 0;
}

export function similarity(a: string, b: string): number {
  const longest = Math.max(a.length, b.length);
  return longest === 0 ? 1 : 1 - levenshtein(a, b) / longest;
}

export function align(text: string, recognized: readonly TimedWord[], duration: number): Alignment {
  const given = [...text.matchAll(/\S+/g)].map((m) => ({ text: m[0], index: m.index ?? 0 }));
  const rec = recognized
    .map((w) => ({ ...w, norm: normalizeToken(w.word) }))
    .filter((w) => w.norm.length > 0);
  const n = given.length;
  const m = rec.length;
  const gNorm = given.map((g) => normalizeToken(g.text));

  // dp over (i text words, j recognized words), restricted to a band around the diagonal.
  const band = 200 + Math.abs(n - m);
  const centre = (i: number) => (n === 0 ? 0 : Math.round((i * m) / n));
  const lo = (i: number) => Math.max(0, centre(i) - band);
  const width = 2 * band + 2;
  const score = new Float64Array((n + 1) * width).fill(Number.NEGATIVE_INFINITY);
  const kind = new Uint8Array((n + 1) * width); // 1 skip text, 2 skip recognized, 3 match
  const span = new Uint8Array((n + 1) * width);
  const sims = new Float32Array((n + 1) * width);
  const at = (i: number, j: number) => {
    const off = j - lo(i);
    return off >= 0 && off < width && j <= m ? i * width + off : -1;
  };
  const memo = new Map<string, number>();
  const sim = (a: string, b: string) => {
    if (a === b) return 1;
    const key = `${a}\u0000${b}`;
    let v = memo.get(key);
    if (v === undefined) {
      v = similarity(a, b);
      if (memo.size < 200_000) memo.set(key, v);
    }
    return v;
  };
  score[at(0, 0)] = 0;
  for (let i = 0; i <= n; i++) {
    const g = gNorm[i - 1] ?? "";
    for (let j = lo(i); j <= Math.min(m, centre(i) + band); j++) {
      const here = at(i, j);
      if (here < 0 || (i === 0 && j === 0)) continue;
      let best = Number.NEGATIVE_INFINITY;
      const up = i > 0 ? at(i - 1, j) : -1;
      if (up >= 0 && (score[up] ?? -Infinity) + GAP > best) {
        best = (score[up] ?? 0) + GAP;
        kind[here] = 1;
      }
      const left = j > 0 ? at(i, j - 1) : -1;
      if (left >= 0 && (score[left] ?? -Infinity) + GAP > best) {
        best = (score[left] ?? 0) + GAP;
        kind[here] = 2;
      }
      if (i > 0) {
        let joined = "";
        for (let k = 1; k <= MAX_SPAN && j - k >= 0; k++) {
          joined = (rec[j - k]?.norm ?? "") + joined;
          const from = at(i - 1, j - k);
          if (from < 0) continue;
          const base = score[from] ?? Number.NEGATIVE_INFINITY;
          if (base === Number.NEGATIVE_INFINITY) continue;
          const penalty = 1 + 0.1 * (k - 1);
          // Upper bound from the length difference alone; skip hopeless pairs.
          const longest = Math.max(g.length, joined.length) || 1;
          const bound = 1 - Math.abs(g.length - joined.length) / longest;
          if (base + 2 * bound - penalty <= best) {
            if (joined.length > g.length) break;
            continue;
          }
          const s = sim(g, joined);
          if (base + 2 * s - penalty > best) {
            best = base + 2 * s - penalty;
            kind[here] = 3;
            span[here] = k;
            sims[here] = s;
          }
        }
      }
      score[here] = best;
    }
  }

  // Backtrack from the best reachable end.
  const matches: ({ from: number; to: number; sim: number } | null)[] = new Array(n).fill(null);
  let i = n;
  let j = m;
  if (at(n, m) < 0 || score[at(n, m)] === Number.NEGATIVE_INFINITY) {
    let bestJ = lo(n);
    for (let jj = lo(n); jj <= Math.min(m, centre(n) + band); jj++) {
      if ((score[at(n, jj)] ?? -Infinity) > (score[at(n, bestJ)] ?? -Infinity)) bestJ = jj;
    }
    j = bestJ;
  }
  while (i > 0 || j > 0) {
    const here = at(i, j);
    if (here < 0) break;
    const k = kind[here];
    if (k === 1) i--;
    else if (k === 2) j--;
    else if (k === 3) {
      const width_ = span[here] ?? 1;
      const s = sims[here] ?? 0;
      // A poor match is treated as unheard so its time comes from the neighbours.
      matches[i - 1] = s >= 0.34 ? { from: j - width_, to: j, sim: s } : null;
      i--;
      j -= width_;
    } else break;
  }

  const words: AlignedWord[] = given.map((g) => ({ text: g.text, start: 0, end: 0, loss: 1 }));
  let k = 0;
  let lastEnd = 0;
  while (k < n) {
    const hit = matches[k];
    const word = words[k];
    if (hit && word) {
      word.start = Math.max(lastEnd, rec[hit.from]?.start ?? lastEnd);
      word.end = Math.max(word.start, rec[hit.to - 1]?.end ?? word.start);
      word.loss = Math.round((1 - hit.sim) * 1000) / 1000;
      lastEnd = word.end;
      k++;
      continue;
    }
    // A run of unmatched words: spread them over the gap, by length.
    let runEnd = k;
    while (runEnd < n && !matches[runEnd]) runEnd++;
    const next = runEnd < n ? matches[runEnd] : null;
    const gapEnd = Math.max(lastEnd, next ? (rec[next.from]?.start ?? duration) : duration);
    const total = words.slice(k, runEnd).reduce((s, w) => s + w.text.length, 0) || 1;
    let t = lastEnd;
    for (let r = k; r < runEnd; r++) {
      const w = words[r];
      if (!w) continue;
      const share = ((gapEnd - lastEnd) * w.text.length) / total;
      w.start = t;
      w.end = t + share;
      t = w.end;
    }
    lastEnd = gapEnd;
    k = runEnd;
  }

  const round = (x: number) => Math.round(x * 1000) / 1000;
  const characters: AlignedChar[] = [];
  let cursor = 0;
  given.forEach((g, gi) => {
    const w = words[gi];
    if (!w) return;
    const prevEnd = gi > 0 ? (words[gi - 1]?.end ?? 0) : 0;
    for (const ch of text.slice(cursor, g.index)) {
      characters.push({ text: ch, start: round(prevEnd), end: round(w.start) });
    }
    const chars = [...g.text];
    const step = (w.end - w.start) / chars.length;
    chars.forEach((ch, ci) => {
      characters.push({
        text: ch,
        start: round(w.start + ci * step),
        end: round(w.start + (ci + 1) * step),
      });
    });
    cursor = g.index + g.text.length;
  });
  const tailStart = words.at(-1)?.end ?? 0;
  for (const ch of text.slice(cursor))
    characters.push({ text: ch, start: round(tailStart), end: round(tailStart) });

  for (const w of words) {
    w.start = round(w.start);
    w.end = round(w.end);
  }
  const loss = n ? round(words.reduce((s, w) => s + w.loss, 0) / n) : 0;
  return { words, characters, loss };
}
