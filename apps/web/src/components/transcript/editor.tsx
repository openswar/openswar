// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
// Transcript and subtitle editor: one set of timed cues, two views, a shared timeline.
// Edits are undoable and kept as a draft in this browser until the file changes.
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Label,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@swar/ui";
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  PauseIcon,
  PlayIcon,
  PrinterIcon,
  Redo2Icon,
  SaveIcon,
  Undo2Icon,
  WandSparklesIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import {
  type Cue,
  cueAt,
  editText,
  problems as findProblems,
  formatTime,
  insertAfter,
  mergeNext,
  moveTo,
  peaks,
  reflow,
  remove,
  renameSpeaker,
  type SoundEvent,
  setSpeaker,
  setTiming,
  shiftAll,
  speakersOf,
  split,
  wordAt,
  wrapLines,
} from "@/lib/transcript";
import {
  EXPORT_DEFAULTS,
  type ExportFormat,
  FORMATS,
  render,
  toHtml,
  toTxt,
} from "@/lib/transcript-export";
import { SubtitleView } from "./subtitle-view";
import { Timeline } from "./timeline";
import { TranscriptView } from "./transcript-view";

// --- Undoable state ---

interface History {
  past: Cue[][];
  present: Cue[];
  future: Cue[][];
}

type Action = { type: "set"; cues: Cue[] } | { type: "undo" } | { type: "redo" };

const LIMIT = 200;

function history(state: History, action: Action): History {
  switch (action.type) {
    case "set":
      if (action.cues === state.present) return state;
      return {
        past: [...state.past.slice(-LIMIT + 1), state.present],
        present: action.cues,
        future: [],
      };
    case "undo": {
      const prev = state.past.at(-1);
      if (!prev) return state;
      return {
        past: state.past.slice(0, -1),
        present: prev,
        future: [state.present, ...state.future],
      };
    }
    case "redo": {
      const [next, ...rest] = state.future;
      if (!next) return state;
      return { past: [...state.past, state.present], present: next, future: rest };
    }
  }
}

// --- Drafts (per-browser convenience; never required) ---

const draftKey = (key: string) => `swar:transcript-draft:${key}`;

function loadDraft(key: string): Cue[] | null {
  try {
    const raw = localStorage.getItem(draftKey(key));
    const parsed = raw ? (JSON.parse(raw) as { cues?: Cue[] }) : null;
    return Array.isArray(parsed?.cues) ? parsed.cues : null;
  } catch {
    return null;
  }
}

function saveDraft(key: string, cues: Cue[] | null) {
  try {
    if (cues) localStorage.setItem(draftKey(key), JSON.stringify({ cues, saved: Date.now() }));
    else localStorage.removeItem(draftKey(key));
  } catch {
    // Storage full or blocked: drafts are optional.
  }
}

function download(name: string, body: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Prints an HTML document from a hidden frame, so the browser can save it as PDF. */
function printHtml(html: string) {
  const frame = Object.assign(document.createElement("iframe"), { srcdoc: html });
  // The document is escaped, but it holds transcript text other members may have written:
  // never let it run scripts. Same-origin lets this page call print(); modals allow printing.
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;visibility:hidden";
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60_000);
  };
  document.body.appendChild(frame);
}

async function decodePeaks(file: Blob): Promise<Float32Array | null> {
  // Decoding needs the whole file in memory; skip the waveform for very large media.
  if (file.size > 200 * 1024 * 1024) return null;
  const Ctx =
    window.AudioContext ??
    (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  const ctx = new Ctx({ sampleRate: 8000 });
  try {
    const audio = await ctx.decodeAudioData(await file.arrayBuffer());
    return peaks(audio.getChannelData(0), Math.min(20_000, Math.ceil(audio.duration * 50)));
  } catch {
    return null;
  } finally {
    ctx.close().catch(() => {});
  }
}

export interface TranscriptEditorProps {
  initial: Cue[];
  /** Sounds detected alongside the speech; shown as chips that seek. */
  events?: SoundEvent[];
  /** Saves the edited transcript (to history); shows a Save button when given. */
  onSave?: (cues: Cue[]) => Promise<boolean>;
  file: File;
  src: string;
  duration: number;
  language: string;
  title: string;
}

export function TranscriptEditor({
  initial,
  file,
  src,
  duration,
  language,
  title,
  events = [],
  onSave,
}: TranscriptEditorProps) {
  const t = useTranslations("transcriptEditor");
  const ids = { stamps: useId(), lineChars: useId(), shift: useId() };
  const key = `${file.name}:${file.size}:${file.lastModified}`;
  const [restored, setRestored] = useState(false);
  const [state, dispatch] = useReducer(history, initial, (cues) => ({
    past: [],
    present: cues,
    future: [],
  }));
  const cues = state.present;
  const set = useCallback((next: Cue[]) => dispatch({ type: "set", cues: next }), []);

  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [waveform, setWaveform] = useState<Float32Array | null>(null);
  const [tab, setTab] = useState("transcript");
  const [timestamps, setTimestamps] = useState(false);
  const [lineChars, setLineChars] = useState(EXPORT_DEFAULTS.maxLineChars);
  const [shift, setShift] = useState("0.5");
  const [copied, setCopied] = useState(false);
  const [savedCues, setSavedCues] = useState<Cue[]>(initial);
  const [saving, setSaving] = useState<"idle" | "saving" | "error">("idle");
  const isVideo = file.type.startsWith("video/");
  const mediaDuration = Math.max(duration, cues.at(-1)?.end ?? 0);

  // Restore a draft for this file once, after mount (localStorage is browser-only).
  useEffect(() => {
    const draft = loadDraft(key);
    if (draft?.length) {
      set(draft);
      setRestored(true);
    }
  }, [key, set]);

  useEffect(() => {
    if (state.past.length || state.future.length) saveDraft(key, cues);
  }, [key, cues, state.past.length, state.future.length]);

  useEffect(() => {
    let alive = true;
    decodePeaks(file).then((p) => alive && setWaveform(p));
    return () => {
      alive = false;
    };
  }, [file]);

  // Follow playback smoothly (timeupdate fires only ~4 times a second).
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      if (media.current) setTime(media.current.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const seek = useCallback((at: number) => {
    const el = media.current;
    if (!el) return;
    el.currentTime = at;
    setTime(at);
  }, []);

  const playCue = useCallback(
    (cue: Cue) => {
      seek(cue.start);
      media.current?.play().catch(() => {});
    },
    [seek],
  );

  // Keyboard: undo/redo outside text fields.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, [contenteditable=true]")) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        dispatch({ type: e.shiftKey ? "redo" : "undo" });
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        dispatch({ type: "redo" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const activeCue = cueAt(cues, time);
  const current = activeCue >= 0 ? cues[activeCue] : undefined;
  const activeWord = current ? wordAt(current, time) : -1;
  const issues = useMemo(() => findProblems(cues), [cues]);

  const handlers = useMemo(
    () => ({
      onEdit: (id: string, text: string) => set(editText(cues, id, text)),
      onTiming: (id: string, s: number, e: number) => set(setTiming(cues, id, s, e, mediaDuration)),
      onSplit: (id: string, at: number) => set(split(cues, id, at)),
      onMerge: (id: string) => set(mergeNext(cues, id)),
      onInsert: (id: string) => set(insertAfter(cues, id, mediaDuration)),
      onRemove: (id: string) => set(remove(cues, id)),
    }),
    [cues, set, mediaDuration],
  );

  const speakers = useMemo(
    () => ({
      speakers: speakersOf(cues),
      onRename: (from: string, to: string) => set(renameSpeaker(cues, from, to)),
      onAssign: (id: string, speaker: string) => set(setSpeaker(cues, id, speaker)),
    }),
    [cues, set],
  );

  const exportOpts = { ...EXPORT_DEFAULTS, timestamps, maxLineChars: lineChars, title, language };
  const base = title.replace(/[^\p{L}\p{N}_ .-]+/gu, "_") || "transcript";

  return (
    <div className="flex flex-col gap-4">
      {restored ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-accent-soft px-3 py-2 text-sm">
          <span>{t("restored")}</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              saveDraft(key, null);
              set(initial);
              setRestored(false);
            }}
          >
            {t("discardDraft")}
          </Button>
        </div>
      ) : null}

      <div className="relative overflow-hidden rounded-lg bg-surface-2">
        {isVideo ? (
          // biome-ignore lint/a11y/useMediaCaption: the editor overlays the cues being edited
          <video
            ref={media}
            src={src}
            controls
            playsInline
            className="max-h-[50vh] w-full bg-black"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onSeeked={(e) => setTime(e.currentTarget.currentTime)}
            onTimeUpdate={(e) => !playing && setTime(e.currentTarget.currentTime)}
          />
        ) : (
          // biome-ignore lint/a11y/useMediaCaption: the transcript below is the caption
          <audio
            ref={media}
            src={src}
            controls
            className="w-full"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onSeeked={(e) => setTime(e.currentTarget.currentTime)}
            onTimeUpdate={(e) => !playing && setTime(e.currentTarget.currentTime)}
          />
        )}
        {isVideo && current?.text ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-14 flex justify-center px-4">
            <p className="rounded bg-black/75 px-3 py-1 text-center text-base leading-snug text-white">
              {wrapLines(current.text, lineChars).map((line) => (
                <span key={line} className="block">
                  {line}
                </span>
              ))}
            </p>
          </div>
        ) : null}
      </div>

      <Timeline
        cues={cues}
        duration={mediaDuration}
        time={time}
        playing={playing}
        waveform={waveform}
        selectedId={selectedId}
        onSeek={seek}
        onSelect={setSelectedId}
        onTiming={handlers.onTiming}
        onMove={(id, start) => set(moveTo(cues, id, start, mediaDuration))}
      />

      {events.length ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-fg-muted">{t("sounds")}</span>
          {events.map((e) => (
            <button
              key={`${e.type}-${e.start}`}
              type="button"
              onClick={() => seek(e.start)}
              aria-label={t("playSound", { type: e.type, time: formatTime(e.start) })}
              className="rounded-full border border-border bg-surface px-2 py-0.5 text-xs hover:bg-surface-2"
            >
              {e.type}{" "}
              <span className="font-mono text-fg-muted tabular-nums">
                {formatTime(e.start).replace(/\.\d+$/, "")}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={playing ? t("pause") : t("play")}
            onClick={() =>
              playing ? media.current?.pause() : media.current?.play().catch(() => {})
            }
          >
            {playing ? <PauseIcon aria-hidden /> : <PlayIcon aria-hidden />}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("undo")}
            disabled={!state.past.length}
            onClick={() => dispatch({ type: "undo" })}
          >
            <Undo2Icon aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("redo")}
            disabled={!state.future.length}
            onClick={() => dispatch({ type: "redo" })}
          >
            <Redo2Icon aria-hidden />
          </Button>
        </div>
        <div className="flex flex-wrap gap-2">
          {onSave ? (
            <Button
              size="sm"
              variant={cues === savedCues ? "outline" : "primary"}
              disabled={cues === savedCues}
              loading={saving === "saving"}
              onClick={async () => {
                setSaving("saving");
                const snapshot = cues;
                const ok = await onSave(snapshot);
                if (ok) setSavedCues(snapshot);
                setSaving(ok ? "idle" : "error");
              }}
            >
              <SaveIcon aria-hidden />
              {saving === "error" ? t("saveFailed") : cues === savedCues ? t("saved") : t("save")}
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              await navigator.clipboard.writeText(toTxt(cues, exportOpts).trim());
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
            {copied ? t("copied") : t("copy")}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                <DownloadIcon aria-hidden />
                {t("export")}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>{t("documents")}</DropdownMenuLabel>
              {(["txt", "docx", "html", "json"] as ExportFormat[]).map((f) => (
                <DropdownMenuItem
                  key={f}
                  onSelect={() =>
                    download(`${base}.${f}`, render(f, cues, exportOpts), FORMATS[f].mime)
                  }
                >
                  {FORMATS[f].label}
                </DropdownMenuItem>
              ))}
              <DropdownMenuItem onSelect={() => printHtml(toHtml(cues, exportOpts))}>
                <PrinterIcon aria-hidden />
                {t("pdf")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{t("subtitles")}</DropdownMenuLabel>
              {(["srt", "vtt"] as ExportFormat[]).map((f) => (
                <DropdownMenuItem
                  key={f}
                  onSelect={() =>
                    download(`${base}.${f}`, render(f, cues, exportOpts), FORMATS[f].mime)
                  }
                >
                  {FORMATS[f].label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="transcript">{t("transcriptTab")}</TabsTrigger>
          <TabsTrigger value="subtitles">
            {t("subtitlesTab")}
            {issues.size ? (
              <span className="ms-1.5 rounded-full bg-danger-soft px-1.5 text-xs">
                {issues.size}
              </span>
            ) : null}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="transcript" className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <Switch id={ids.stamps} checked={timestamps} onCheckedChange={setTimestamps} />
            <Label htmlFor={ids.stamps}>{t("timestampsInExports")}</Label>
          </div>
          <p className="text-xs text-fg-muted">{t("transcriptHint")}</p>
          <TranscriptView
            cues={cues}
            activeCue={activeCue}
            activeWord={activeWord}
            onSeek={seek}
            onEdit={handlers.onEdit}
            speakers={speakers}
          />
        </TabsContent>

        <TabsContent value="subtitles" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface p-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor={ids.lineChars}>{t("lineChars")}</Label>
              <Input
                id={ids.lineChars}
                type="number"
                min={16}
                max={80}
                value={lineChars}
                onChange={(e) =>
                  setLineChars(Math.min(80, Math.max(16, Number(e.target.value) || 42)))
                }
                className="h-8 w-20"
              />
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => set(reflow(cues, { maxLineChars: lineChars, maxDuration: 6 }))}
            >
              <WandSparklesIcon aria-hidden />
              {t("reflow")}
            </Button>
            <div className="flex items-end gap-1.5">
              <div className="flex flex-col gap-1">
                <Label htmlFor={ids.shift}>{t("shiftBy")}</Label>
                <Input
                  id={ids.shift}
                  inputMode="decimal"
                  value={shift}
                  onChange={(e) => setShift(e.target.value)}
                  className="h-8 w-20 font-mono"
                />
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const delta = Number(shift.replace(",", "."));
                  if (Number.isFinite(delta) && delta) set(shiftAll(cues, delta));
                }}
              >
                {t("shift")}
              </Button>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => set(insertAfter(cues, null, mediaDuration))}
            >
              {t("insertFirst")}
            </Button>
          </div>
          <p className="text-xs text-fg-muted">{t("subtitlesHint")}</p>
          <SubtitleView
            cues={cues}
            activeCue={activeCue}
            selectedId={selectedId}
            problems={issues}
            onSelect={setSelectedId}
            onPlay={playCue}
            {...handlers}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
