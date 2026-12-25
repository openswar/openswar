// SPDX-License-Identifier: AGPL-3.0-or-later
// The dictation bar: a pill at the bottom of the screen that opens up while we listen.
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { type BarPhase, dictationKey, onBarLevel, onBarPhase, setupStatus } from "./tauri";

const BARS = 11;
const SILENCE: number[] = Array(BARS).fill(0);
const PROBLEM_MS = 4000;

const SIZE = {
  idle: "h-2 w-10 opacity-70",
  listening: "h-8 w-28",
  handsFree: "h-8 px-4",
  working: "h-8 w-16",
  problem: "h-8 px-4",
};

/** Newest level in the middle, older ones moving outwards on both sides. */
function mirrored(levels: number[]): { id: string; level: number }[] {
  const middle = (BARS - 1) / 2;
  return SILENCE.map((_, i) => ({ id: `bar-${i}`, level: levels[Math.abs(i - middle)] ?? 0 }));
}

export function Bar() {
  const t = useTranslations("dictationBar");
  const [state, setState] = useState<BarPhase>({ phase: "idle" });
  const [levels, setLevels] = useState(SILENCE);
  const [shortcut, setShortcut] = useState("Fn");
  const handsFree = state.phase === "listening" && state.handsFree;

  useEffect(() => {
    setupStatus().then((s) => setShortcut(dictationKey(s)), console.error);
  }, []);

  useEffect(
    () =>
      onBarPhase((next) => {
        setState(next);
        if (next.phase === "listening" && !next.handsFree) setLevels(SILENCE);
      }),
    [],
  );
  useEffect(
    () => onBarLevel((level) => setLevels((old) => [level, ...old.slice(0, BARS - 1)])),
    [],
  );
  useEffect(() => {
    if (state.phase !== "problem") return;
    const timer = setTimeout(() => setState({ phase: "idle" }), PROBLEM_MS);
    return () => clearTimeout(timer);
  }, [state]);

  return (
    <div className="flex h-full items-end justify-center pb-2">
      <div
        role="status"
        className={`flex items-center justify-center gap-[3px] overflow-hidden rounded-full border border-white/30 bg-black/90 text-white transition-[width,height,opacity] duration-200 ease-out motion-reduce:transition-none ${SIZE[handsFree ? "handsFree" : state.phase]}`}
      >
        {state.phase === "listening" ? (
          <>
            <span className="sr-only">{t("listening")}</span>
            {handsFree ? (
              <span aria-hidden className="mr-1.5 size-2 shrink-0 rounded-full bg-red-500" />
            ) : null}
            {mirrored(levels).map(({ id, level }) => (
              <span
                key={id}
                aria-hidden
                className="w-[3px] rounded-full bg-white transition-[height] duration-75"
                style={{ height: `${3 + level * 17}px` }}
              />
            ))}
            {handsFree ? (
              <span className="ml-1.5 whitespace-nowrap text-xs font-medium">
                {t("handsFree", { shortcut })}
              </span>
            ) : null}
          </>
        ) : null}
        {state.phase === "working" ? (
          <>
            <span className="sr-only">{t("working")}</span>
            {[0, 150, 300].map((delay) => (
              <span
                key={delay}
                aria-hidden
                className="mx-px size-1.5 animate-pulse rounded-full bg-white"
                style={{ animationDelay: `${delay}ms`, animationDuration: "900ms" }}
              />
            ))}
          </>
        ) : null}
        {state.phase === "problem" ? (
          <span className="whitespace-nowrap text-xs font-medium">{t(state.issue)}</span>
        ) : null}
      </div>
    </div>
  );
}
