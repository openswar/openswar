// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import {
  Badge,
  Button,
  Card,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  Input,
  Label,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from "@swar/ui";
import {
  ArrowLeftIcon,
  BookmarkIcon,
  BookOpenIcon,
  MoonIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { fromText, importFile } from "@/lib/reader/import";
import {
  addBookmark,
  loadLibrary,
  newDoc,
  progress,
  RATES,
  type ReaderDoc,
  SLEEP_MINUTES,
  saveLibrary,
  titleFrom,
} from "@/lib/reader/library";
import {
  clock,
  decodeAudio,
  estimateSeconds,
  type SpeechWithTimestamps,
  type WordTiming,
  wordAt,
  wordIndexAt,
  wordTimings,
} from "@/lib/reader/timing";

interface Voice {
  voice_id: string;
  engine_id: string;
  name: string;
  language: string | null;
}

interface Clip {
  url: string;
  words: WordTiming[];
}

const ACCEPT = ".txt,.md,.markdown,.html,.htm,.xhtml,.docx,.epub";
/** Paragraphs synthesized ahead of the one playing. */
const PREFETCH = 1;
/** Clips kept around the current paragraph; others are released. */
const KEEP_BEHIND = 2;
const SLEEP_END_OF_PARAGRAPH = "paragraph";

async function problemDetail(res: Response): Promise<string> {
  try {
    const body = await res.json();
    return body.detail ?? body.title ?? res.statusText;
  } catch {
    return res.statusText;
  }
}

/** Voices grouped under their language's name in the UI language. */
function byLanguage(voices: Voice[], locale: string): [string, Voice[]][] {
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([locale], { type: "language" });
  } catch {}
  const groups = new Map<string, Voice[]>();
  for (const v of voices) {
    let name = v.language ?? "—";
    try {
      name = (v.language && names?.of(v.language)) || name;
    } catch {}
    groups.set(name, [...(groups.get(name) ?? []), v]);
  }
  return [...groups.entries()];
}

// --- Library (import + list) ---

function ImportCard({ onAdd }: { onAdd: (doc: ReaderDoc) => void }) {
  const t = useTranslations("readerPage");
  const ids = { text: useId(), title: useId(), file: useId() };
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onFile(file: File) {
    setBusy(true);
    setError(null);
    try {
      const imported = await importFile(file);
      if (imported.paragraphs.length === 0) throw new Error(t("emptyFile"));
      onAdd(newDoc(imported.title, imported.paragraphs));
    } catch (e) {
      setError(t("importError", { reason: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-4">
      <Tabs defaultValue="paste">
        <TabsList>
          <TabsTrigger value="paste">{t("paste")}</TabsTrigger>
          <TabsTrigger value="file">{t("file")}</TabsTrigger>
        </TabsList>
        <TabsContent value="paste" className="flex flex-col gap-3 pt-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.title}>{t("titleLabel")}</Label>
            <Input
              id={ids.title}
              value={title}
              placeholder={t("titlePlaceholder")}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.text}>{t("textLabel")}</Label>
            <Textarea
              id={ids.text}
              rows={8}
              value={text}
              placeholder={t("textPlaceholder")}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <div className="flex justify-end">
            <Button
              disabled={!text.trim()}
              onClick={() => {
                onAdd(newDoc(title || titleFrom(text), fromText(text)));
                setText("");
                setTitle("");
              }}
            >
              <BookOpenIcon aria-hidden />
              {t("startReading")}
            </Button>
          </div>
        </TabsContent>
        <TabsContent value="file" className="flex flex-col gap-3 pt-3">
          <label
            htmlFor={ids.file}
            className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm hover:bg-surface-2"
          >
            {busy ? <Spinner /> : <UploadIcon aria-hidden className="size-6 text-fg-muted" />}
            <span className="font-medium">{t("chooseFile")}</span>
            <span className="text-xs text-fg-muted">{t("fileTypes")}</span>
          </label>
          <input
            id={ids.file}
            type="file"
            accept={ACCEPT}
            className="sr-only"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void onFile(file);
            }}
          />
        </TabsContent>
      </Tabs>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </Card>
  );
}

function LibraryList({
  docs,
  onOpen,
  onDelete,
}: {
  docs: ReaderDoc[];
  onOpen: (doc: ReaderDoc) => void;
  onDelete: (doc: ReaderDoc) => void;
}) {
  const t = useTranslations("readerPage");
  const tPage = useTranslations("pages.reader");
  const format = useFormatter();
  if (docs.length === 0) {
    return (
      <EmptyState
        icon={BookOpenIcon}
        title={tPage("emptyTitle")}
        description={tPage("emptyBody")}
        className="rounded-lg border border-border py-12"
      />
    );
  }
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-medium">{t("library")}</h2>
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
        {[...docs]
          .sort((a, b) => b.opened - a.opened)
          .map((doc) => {
            const done = progress(doc);
            return (
              <li key={doc.id} className="flex items-center gap-3 px-4 py-3">
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  onClick={() => onOpen(doc)}
                >
                  <p className="truncate text-sm font-medium">{doc.title}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-fg-muted">
                    <span>{t("paragraphs", { count: doc.paragraphs.length })}</span>
                    <span aria-hidden>·</span>
                    <span>{t("listenTime", { time: clock(estimateSeconds(doc.paragraphs)) })}</span>
                    <span aria-hidden>·</span>
                    <span>{format.relativeTime(new Date(doc.opened))}</span>
                    {done > 0 ? (
                      <Badge>{t("percentDone", { percent: Math.round(done * 100) })}</Badge>
                    ) : null}
                  </p>
                  <div className="mt-2 h-1 overflow-hidden rounded-full bg-surface-2">
                    <div className="h-full bg-accent" style={{ width: `${done * 100}%` }} />
                  </div>
                </button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("remove", { title: doc.title })}
                  onClick={() => onDelete(doc)}
                >
                  <Trash2Icon aria-hidden />
                </Button>
              </li>
            );
          })}
      </ul>
    </section>
  );
}

// --- Player ---

function Player({
  doc,
  voices,
  onChange,
  onClose,
}: {
  doc: ReaderDoc;
  voices: Voice[];
  onChange: (doc: ReaderDoc) => void;
  onClose: () => void;
}) {
  const t = useTranslations("readerPage");
  const ids = { voice: useId(), rate: useId(), sleep: useId() };
  const locale = useLocale();
  const audio = useRef<HTMLAudioElement>(null);
  const clips = useRef(new Map<number, Promise<Clip>>());
  const docRef = useRef(doc);
  docRef.current = doc;

  const [voice, setVoice] = useState(
    doc.voice && voices.some((v) => v.voice_id === doc.voice)
      ? doc.voice
      : (voices.find((v) => v.voice_id === "af_heart")?.voice_id ?? voices[0]?.voice_id ?? ""),
  );
  const [rate, setRate] = useState(doc.rate ?? 1);
  const [paragraph, setParagraph] = useState(doc.position.paragraph);
  const paragraphRef = useRef(paragraph);
  paragraphRef.current = paragraph;
  const [words, setWords] = useState<WordTiming[]>([]);
  const [word, setWord] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sleep, setSleep] = useState<string>("off");
  const [sleepAt, setSleepAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const current = useRef<HTMLParagraphElement>(null);
  // Bumped on every play request so a slow synthesis cannot start a paragraph that the
  // listener has already moved past.
  const request = useRef(0);

  // Read through a ref so a voice change applies to the very next request.
  const voiceRef = useRef(voice);
  voiceRef.current = voice;

  const release = useCallback((keep: (i: number) => boolean) => {
    for (const [i, clip] of clips.current) {
      if (keep(i)) continue;
      clips.current.delete(i);
      clip.then((c) => URL.revokeObjectURL(c.url)).catch(() => {});
    }
  }, []);

  const synth = useCallback(
    (i: number): Promise<Clip> => {
      const cached = clips.current.get(i);
      if (cached) return cached;
      const text = docRef.current.paragraphs[i] ?? "";
      const id = voiceRef.current;
      const engine = voices.find((v) => v.voice_id === id)?.engine_id ?? "";
      const pending = fetch("/v1/audio/speech/with-timestamps", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: engine, voice: id, input: text, response_format: "mp3" }),
      }).then(async (res) => {
        if (!res.ok) throw new Error(await problemDetail(res));
        const body = (await res.json()) as SpeechWithTimestamps;
        return {
          url: URL.createObjectURL(decodeAudio(body)),
          words: wordTimings(text, body.alignment, body.duration_s),
        };
      });
      clips.current.set(i, pending);
      // A failed synthesis is retried the next time the paragraph is requested.
      pending.catch(() => clips.current.delete(i));
      return pending;
    },
    [voices],
  );

  const savePosition = useCallback(
    (patch: Partial<ReaderDoc>) => {
      onChange({ ...docRef.current, opened: Date.now(), ...patch });
    },
    [onChange],
  );

  const play = useCallback(
    async (i: number, at: number | { word: number } = 0) => {
      const el = audio.current;
      if (!el || i < 0 || i >= docRef.current.paragraphs.length) return;
      const id = ++request.current;
      setParagraph(i);
      setWord(-1);
      setError(null);
      setLoading(true);
      el.pause();
      try {
        const clip = await synth(i);
        if (id !== request.current) return;
        setWords(clip.words);
        el.src = clip.url;
        el.playbackRate = rate;
        const start = typeof at === "number" ? at : (clip.words[at.word]?.start ?? 0);
        el.currentTime = start;
        await el.play();
        savePosition({ position: { paragraph: i, time: start } });
        release((k) => k >= i - KEEP_BEHIND && k <= i + PREFETCH);
        for (let k = 1; k <= PREFETCH; k++) {
          if (i + k < docRef.current.paragraphs.length) synth(i + k).catch(() => {});
        }
      } catch (e) {
        if (id === request.current) {
          setError(t("speechError", { reason: e instanceof Error ? e.message : String(e) }));
        }
      } finally {
        if (id === request.current) setLoading(false);
      }
    },
    [synth, rate, release, savePosition, t],
  );

  useEffect(() => () => release(() => false), [release]);

  useEffect(() => {
    if (audio.current) audio.current.playbackRate = rate;
  }, [rate]);

  // Word highlighting: timeupdate fires only a few times a second, which lags at 4×.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const el = audio.current;
      if (el) setWord(wordAt(words, el.currentTime));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, words]);

  // Keep the paragraph being read in view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the paragraph changes
  useEffect(() => {
    current.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [paragraph]);

  // Sleep timer.
  useEffect(() => {
    if (sleepAt === null) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= sleepAt) {
        audio.current?.pause();
        setSleepAt(null);
        setSleep("off");
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [sleepAt]);

  // Media keys and the lock screen.
  useEffect(() => {
    const session = typeof navigator !== "undefined" ? navigator.mediaSession : undefined;
    if (!session) return;
    session.metadata = new MediaMetadata({ title: doc.title, artist: "OpenSwar Reader" });
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", () => void audio.current?.play()],
      ["pause", () => audio.current?.pause()],
      ["previoustrack", () => void play(paragraph - 1)],
      ["nexttrack", () => void play(paragraph + 1)],
    ];
    for (const [action, handler] of handlers) {
      try {
        session.setActionHandler(action, handler);
      } catch {}
    }
    return () => {
      for (const [action] of handlers) {
        try {
          session.setActionHandler(action, null);
        } catch {}
      }
    };
  }, [doc.title, paragraph, play]);

  // Space plays/pauses; ← and → move between paragraphs (outside form fields and menus).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (target?.closest("input, textarea, select, button, [role=menu], [role=listbox]")) return;
      if (e.key === " ") {
        e.preventDefault();
        toggleRef.current();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        void play(paragraphRef.current + 1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        void play(paragraphRef.current - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [play]);

  function toggle() {
    const el = audio.current;
    if (!el) return;
    if (playing) el.pause();
    else if (el.src && !el.ended && !loading) void el.play();
    else void play(paragraph, doc.position.paragraph === paragraph ? doc.position.time : 0);
  }

  /** Plays paragraph `i` from word `w` (synthesizing it first when needed). */
  function playFromWord(i: number, w: number) {
    return play(i, { word: w });
  }

  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;

  function changeVoice(id: string) {
    const wasPlaying = playing;
    voiceRef.current = id;
    setVoice(id);
    savePosition({ voice: id });
    release(() => false);
    audio.current?.pause();
    audio.current?.removeAttribute("src");
    // Carry on from the same word in the new voice.
    if (wasPlaying) void playFromWord(paragraph, Math.max(0, word));
  }

  function seekToWord(i: number, w: number) {
    const target = words[w];
    if (i === paragraph && audio.current?.src && target) {
      audio.current.currentTime = target.start;
      if (!playing) void audio.current.play();
      return;
    }
    void playFromWord(i, w);
  }

  function bookmark() {
    // After the document finishes there is no clip loaded; bookmark the paragraph start.
    const time = audio.current?.src ? audio.current.currentTime : 0;
    onChange(addBookmark(docRef.current, paragraph, time));
  }

  const sleepLeft = sleepAt === null ? null : Math.max(0, (sleepAt - now) / 1000);
  const total = doc.paragraphs.length;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onClose}>
          <ArrowLeftIcon aria-hidden />
          {t("backToLibrary")}
        </Button>
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{doc.title}</h2>
      </div>

      <Card className="sticky top-2 z-10 flex flex-col gap-3 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("previous")}
            disabled={paragraph === 0}
            onClick={() => void play(paragraph - 1)}
          >
            <SkipBackIcon aria-hidden />
          </Button>
          <Button
            size="icon"
            aria-label={playing ? t("pause") : t("play")}
            loading={loading}
            disabled={!voice}
            onClick={toggle}
          >
            {playing ? <PauseIcon aria-hidden /> : <PlayIcon aria-hidden />}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("next")}
            disabled={paragraph >= total - 1}
            onClick={() => void play(paragraph + 1)}
          >
            <SkipForwardIcon aria-hidden />
          </Button>
          <span className="text-xs text-fg-muted tabular-nums">
            {t("position", { current: paragraph + 1, total })}
          </span>
          <div className="ml-auto flex items-center gap-1">
            <Button variant="ghost" size="icon-sm" aria-label={t("addBookmark")} onClick={bookmark}>
              <BookmarkIcon aria-hidden />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" disabled={doc.bookmarks.length === 0}>
                  {t("bookmarks", { count: doc.bookmarks.length })}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-w-80">
                <DropdownMenuLabel>{t("bookmarksTitle")}</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {doc.bookmarks.map((b) => (
                  <DropdownMenuItem
                    key={`${b.paragraph}:${b.time}`}
                    onSelect={() => void play(b.paragraph, b.time)}
                    className="flex flex-col items-start gap-0.5"
                  >
                    <span className="text-xs text-fg-muted">
                      {t("bookmarkAt", { paragraph: b.paragraph + 1, time: clock(b.time) })}
                    </span>
                    <span className="line-clamp-2 text-sm">{b.label}</span>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => onChange({ ...docRef.current, bookmarks: [] })}>
                  {t("clearBookmarks")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor={ids.voice} className="text-xs">
              {t("voice")}
            </Label>
            <Select value={voice} onValueChange={changeVoice} disabled={voices.length === 0}>
              <SelectTrigger id={ids.voice}>
                <SelectValue placeholder={t("noVoices")} />
              </SelectTrigger>
              <SelectContent>
                {byLanguage(voices, locale).map(([language, list]) => (
                  <SelectGroup key={language}>
                    <div className="px-2 pt-2 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">
                      {language}
                    </div>
                    {list.map((v) => (
                      <SelectItem key={v.voice_id} value={v.voice_id}>
                        {v.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor={ids.rate} className="text-xs">
              {t("speed")}
            </Label>
            <Select
              value={String(rate)}
              onValueChange={(v) => {
                setRate(Number(v));
                savePosition({ rate: Number(v) });
              }}
            >
              <SelectTrigger id={ids.rate}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RATES.map((r) => (
                  <SelectItem key={r} value={String(r)}>
                    {`${r}×`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor={ids.sleep} className="text-xs">
              {t("sleepTimer")}
            </Label>
            <Select
              value={sleep}
              onValueChange={(v) => {
                setSleep(v);
                setNow(Date.now());
                setSleepAt(
                  v === "off" || v === SLEEP_END_OF_PARAGRAPH
                    ? null
                    : Date.now() + Number(v) * 60_000,
                );
              }}
            >
              <SelectTrigger id={ids.sleep}>
                <span className="flex items-center gap-1.5">
                  {sleep !== "off" ? <MoonIcon aria-hidden className="size-3.5" /> : null}
                  {sleep === "off"
                    ? t("sleepOff")
                    : sleep === SLEEP_END_OF_PARAGRAPH
                      ? t("sleepParagraph")
                      : t("sleepLeft", { time: clock(sleepLeft ?? 0) })}
                </span>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="off">{t("sleepOff")}</SelectItem>
                {SLEEP_MINUTES.map((m) => (
                  <SelectItem key={m} value={String(m)}>
                    {t("sleepMinutes", { minutes: m })}
                  </SelectItem>
                ))}
                <SelectItem value={SLEEP_END_OF_PARAGRAPH}>{t("sleepParagraph")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </Card>

      {/* biome-ignore lint/a11y/useMediaCaption: the text being read is shown and highlighted below */}
      <audio
        ref={audio}
        hidden
        onPlay={() => setPlaying(true)}
        onPause={() => {
          setPlaying(false);
          const el = audio.current;
          if (el?.src) savePosition({ position: { paragraph, time: el.currentTime } });
        }}
        onEnded={() => {
          setPlaying(false);
          if (sleep === SLEEP_END_OF_PARAGRAPH) {
            setSleep("off");
            savePosition({ position: { paragraph: Math.min(paragraph + 1, total - 1), time: 0 } });
            return;
          }
          if (paragraph + 1 < total) void play(paragraph + 1);
          else {
            // Finished: the next Play starts again from the top.
            audio.current?.removeAttribute("src");
            setParagraph(0);
            setWords([]);
            savePosition({ position: { paragraph: 0, time: 0 } });
          }
        }}
      />

      {/* Clicking a word reads from there; keyboard users have Space and the arrow keys. */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: keyboard control is the page-level shortcuts above */}
      <article
        className="flex cursor-pointer flex-col gap-4 text-base leading-relaxed"
        onClick={(e) => {
          if (window.getSelection()?.toString()) return; // selecting text, not seeking
          const hit = wordUnderPointer(e.clientX, e.clientY);
          if (hit) seekToWord(hit.paragraph, hit.word);
        }}
      >
        {doc.paragraphs.map((text, i) => {
          const active = i === paragraph;
          return (
            <p
              // biome-ignore lint/suspicious/noArrayIndexKey: paragraphs are fixed for a document
              key={i}
              data-paragraph={i}
              ref={active ? current : undefined}
              className={cn(
                "rounded-md px-2 py-1 transition-colors",
                active ? "bg-surface-2" : "text-fg-muted",
              )}
            >
              {active && words.length ? renderWords(text, words, word) : text}
            </p>
          );
        })}
      </article>
    </div>
  );
}

/** The active paragraph, with the word being spoken marked. */
function renderWords(text: string, words: WordTiming[], active: number) {
  const w = words[active];
  if (!w) return text;
  return (
    <>
      {text.slice(0, w.from)}
      <mark aria-current="true" className="rounded-sm bg-accent text-accent-fg">
        {text.slice(w.from, w.to)}
      </mark>
      {text.slice(w.to)}
    </>
  );
}

/** The paragraph and word index under a click, from the caret position at that point. */
function wordUnderPointer(x: number, y: number): { paragraph: number; word: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  let node: Node | null = null;
  let offset = 0;
  if (doc.caretPositionFromPoint) {
    const pos = doc.caretPositionFromPoint(x, y);
    node = pos?.offsetNode ?? null;
    offset = pos?.offset ?? 0;
  } else if (document.caretRangeFromPoint) {
    const range = document.caretRangeFromPoint(x, y);
    node = range?.startContainer ?? null;
    offset = range?.startOffset ?? 0;
  }
  const el = node instanceof Element ? node : node?.parentElement;
  const p = el?.closest<HTMLElement>("p[data-paragraph]");
  if (!node || !p) return null;
  // Character offset within the paragraph: text before this node, plus the caret offset.
  let before = 0;
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t && t !== node; t = walker.nextNode()) {
    before += t.textContent?.length ?? 0;
  }
  return {
    paragraph: Number(p.dataset.paragraph),
    word: wordIndexAt(p.textContent ?? "", before + offset),
  };
}

// --- Page ---

export function Reader() {
  const t = useTranslations("readerPage");
  const [docs, setDocs] = useState<ReaderDoc[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [voices, setVoices] = useState<Voice[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [unsaved, setUnsaved] = useState(false);

  useEffect(() => setDocs(loadLibrary()), []);

  useEffect(() => {
    let cancelled = false;
    fetch("/v1/voices")
      .then(async (res) => {
        if (!res.ok) throw new Error(await problemDetail(res));
        const list = (await res.json()).voices as Voice[];
        if (!cancelled) setVoices(list);
      })
      .catch(() => {
        if (!cancelled) {
          setVoices([]);
          setLoadError(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const update = useCallback((next: ReaderDoc[]) => {
    setDocs(next);
    setUnsaved(!saveLibrary(next) && next.length > 0);
  }, []);

  const changeDoc = useCallback((doc: ReaderDoc) => {
    setDocs((prev) => {
      const next = prev.map((d) => (d.id === doc.id ? doc : d));
      setUnsaved(!saveLibrary(next));
      return next;
    });
  }, []);

  const open = docs.find((d) => d.id === openId);

  return (
    <div className="flex flex-col gap-6">
      {loadError ? (
        <p role="alert" className="rounded-md border border-border bg-surface-2 px-4 py-3 text-sm">
          {t("loadError")}
        </p>
      ) : null}
      {unsaved ? (
        <p className="rounded-md border border-border bg-surface-2 px-4 py-3 text-sm">
          {t("notSaved")}
        </p>
      ) : null}
      {open ? (
        voices === null ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : (
          <Player
            key={open.id}
            doc={open}
            voices={voices}
            onChange={changeDoc}
            onClose={() => setOpenId(null)}
          />
        )
      ) : (
        <>
          <ImportCard
            onAdd={(doc) => {
              update([doc, ...docs]);
              setOpenId(doc.id);
            }}
          />
          <LibraryList
            docs={docs}
            onOpen={(doc) => {
              changeDoc({ ...doc, opened: Date.now() });
              setOpenId(doc.id);
            }}
            onDelete={(doc) => update(docs.filter((d) => d.id !== doc.id))}
          />
        </>
      )}
    </div>
  );
}
