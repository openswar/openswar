// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import {
  Button,
  Card,
  FieldHint,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@swar/ui";
import { AudioLinesIcon, UploadIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { type DragEvent, useEffect, useId, useRef, useState } from "react";
import { TranscriptEditor } from "@/components/transcript/editor";
import { fetchHistoryItem, saveTranscript, sourceName } from "@/lib/history";
import { fromVerbose, toVerbose, type VerboseResult } from "@/lib/transcript";
import {
  forgetJob,
  type PendingJob,
  recallJob,
  rememberJob,
  waitForJob,
} from "@/lib/transcription-jobs";
import { RESUMABLE_FROM_BYTES, uploadResumable } from "@/lib/tus";

type Result = VerboseResult;

const LANGUAGES: [string, string][] = [
  ["en", "English"],
  ["hi", "हिन्दी"],
  ["es", "Español"],
  ["fr", "Français"],
  ["de", "Deutsch"],
  ["ja", "日本語"],
  ["zh", "中文"],
];

export function SttWorkspace() {
  const t = useTranslations("sttWorkspace");
  const ids = {
    file: useId(),
    lang: useId(),
    terms: useId(),
    termsHint: useId(),
    redact: useId(),
    redactHint: useId(),
    diarize: useId(),
    diarizeHint: useId(),
    speakers: useId(),
    events: useId(),
    eventsHint: useId(),
  };
  const [file, setFile] = useState<File | null>(null);
  const [fileUrl, setFileUrl] = useState<string | null>(null);
  const [language, setLanguage] = useState("auto");
  const [keyterms, setKeyterms] = useState("");
  const [redact, setRedact] = useState(false);
  const [diarize, setDiarize] = useState(false);
  const [speakers, setSpeakers] = useState("auto");
  const [tagEvents, setTagEvents] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Share of a large file uploaded so far, 0–100, while it uploads. */
  const [uploaded, setUploaded] = useState<number | null>(null);
  /** A background job is waiting for a free worker. */
  const [queued, setQueued] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [dragging, setDragging] = useState(false);
  const [bleeping, setBleeping] = useState(false);
  /** Whether the shown transcript was redacted (so the audio can be bleeped to match). */
  const [redacted, setRedacted] = useState(false);
  /** A background job started before a reload, still being waited for. */
  const [pending, setPending] = useState<PendingJob | null>(null);
  /** Its transcript, when it finished but was not kept in history (needs the file again). */
  const [pendingResult, setPendingResult] = useState<Result | null>(null);
  /** The history item holding this transcript, when the server kept it. */
  const [historyId, setHistoryId] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setFileUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function choose(next: File | undefined) {
    if (!next) return;
    setFile(next);
    setError(null);
    setHistoryId(null);
    // The file whose background transcript finished while the page was closed.
    if (pending && pendingResult && next.name === pending.name && next.size === pending.size) {
      setResult(pendingResult);
      setRedacted(pending.redact);
      setPending(null);
      setPendingResult(null);
      forgetJob(pending.id);
      return;
    }
    setResult(null);
  }

  /** Loads a saved transcript and its media. */
  async function openItem(id: string, alive: () => boolean) {
    const item = await fetchHistoryItem(id);
    if (!item?.transcript) throw new Error(t("itemMissing"));
    const media = await fetch(item.audio_url);
    if (!media.ok) throw new Error(t("itemMissing"));
    const blob = await media.blob();
    const name = sourceName(item) ?? `transcript.${item.format}`;
    if (!alive()) return;
    setFile(new File([blob], name, { type: item.content_type }));
    setResult(item.transcript as unknown as Result);
    setHistoryId(item.id);
  }

  // Open a saved transcript (/stt?item=<history id>), or go back to waiting for a
  // background transcription started before the page was reloaded.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once on load
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("item");
    let alive = true;
    const abort = new AbortController();
    if (id) {
      setBusy(true);
      openItem(id, () => alive)
        .catch((e: Error) => alive && setError(`${t("error")}: ${e.message}`))
        .finally(() => alive && setBusy(false));
    } else {
      const job = recallJob();
      if (job) {
        setPending(job);
        waitForJob(job.id, { signal: abort.signal })
          .then(async (done) => {
            if (!alive) return;
            if (done.history_item_id) {
              forgetJob(job.id);
              setPending(null);
              window.history.replaceState(null, "", `?item=${done.history_item_id}`);
              await openItem(done.history_item_id, () => alive);
            } else {
              setPendingResult(done.result as Result);
            }
          })
          .catch((e: Error) => {
            if (!alive) return;
            forgetJob(job.id);
            setPending(null);
            setError(`${t("error")}: ${e.message}`);
          });
      }
    }
    return () => {
      alive = false;
      abort.abort();
    };
  }, [t]);

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    choose(e.dataTransfer.files[0]);
  }

  async function transcribe() {
    if (!file) return;
    setBusy(true);
    setError(null);
    // Fields must precede the file: the server only reads fields sent before it.
    const form = new FormData();
    form.append("model", "whisper-1");
    form.append("response_format", "verbose_json");
    if (language !== "auto") form.append("language", language);
    for (const term of keyterms
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean)) {
      form.append("keyterms[]", term);
    }
    if (redact) form.append("redact", "true");
    if (diarize) {
      form.append("diarize", "true");
      if (speakers !== "auto") form.append("num_speakers", speakers);
    }
    if (tagEvents) form.append("tag_audio_events", "true");
    try {
      // Large recordings go up in resumable pieces first; a dropped connection or a reload
      // picks up where it stopped.
      if (file.size > RESUMABLE_FROM_BYTES) {
        setUploaded(0);
        const id = await uploadResumable(file, {
          onProgress: (sent, total) => setUploaded(Math.floor((sent / total) * 100)),
        });
        setUploaded(null);
        // Long recordings are transcribed in the background and polled, rather than
        // holding one request open for many minutes.
        form.append("async", "true");
        form.append("upload_id", id);
        const res = await fetch("/v1/audio/transcriptions", { method: "POST", body: form });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.detail ?? res.statusText);
        setQueued(true);
        rememberJob({ id: body.id, name: file.name, size: file.size, redact });
        const job = await waitForJob(body.id, {
          onStatus: (status) => setQueued(status === "queued"),
        }).finally(() => forgetJob(body.id));
        setResult(job.result as Result);
        setRedacted(redact);
        setHistoryId(job.history_item_id);
        return;
      }
      form.append("file", file);
      const res = await fetch("/v1/audio/transcriptions", { method: "POST", body: form });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.detail ?? res.statusText);
      setResult(body as Result);
      setRedacted(redact);
      setHistoryId(res.headers.get("x-swar-history-item-id"));
    } catch (e) {
      setError(`${t("error")}: ${(e as Error).message}`);
    } finally {
      setUploaded(null);
      setQueued(false);
      setBusy(false);
    }
  }

  const base = file?.name.replace(/\.[^.]+$/, "") ?? "transcript";

  /** Downloads the audio with the redacted details bleeped out. */
  async function downloadBleeped() {
    if (!file) return;
    setBleeping(true);
    setError(null);
    const form = new FormData();
    if (language !== "auto") form.append("language", language);
    form.append("response_format", "mp3");
    try {
      // Large files go up resumably (picking up the upload made for the transcript, if
      // it is still there) instead of in one request.
      if (file.size > RESUMABLE_FROM_BYTES) {
        form.append("upload_id", await uploadResumable(file));
      } else {
        form.append("file", file);
      }
      const res = await fetch("/v1/audio/redact", { method: "POST", body: form });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail ?? res.statusText);
      }
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement("a"), {
        href: url,
        download: `${base}-redacted.mp3`,
      });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(`${t("error")}: ${(e as Error).message}`);
    } finally {
      setBleeping(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {!file ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: drop target; the button inside is the keyboard path
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={`flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-16 text-center transition-colors ${
            dragging ? "border-accent bg-accent-soft" : "border-border-strong"
          }`}
        >
          <div className="flex size-11 items-center justify-center rounded-full bg-surface-2">
            <UploadIcon className="size-5 text-fg-muted" aria-hidden />
          </div>
          <p className="text-sm">
            {t("drop")}{" "}
            <button
              type="button"
              className="font-medium underline underline-offset-4"
              onClick={() => input.current?.click()}
            >
              {t("browse")}
            </button>
          </p>
          <p className="text-xs text-fg-muted">{t("limits")}</p>
          <input
            ref={input}
            id={ids.file}
            type="file"
            accept="audio/*,video/*"
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => choose(e.target.files?.[0])}
          />
        </div>
      ) : (
        <Card className="flex flex-col gap-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="truncate text-sm font-medium">{file.name}</p>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setFile(null);
                setHistoryId(null);
                if (window.location.search) window.history.replaceState(null, "", "/stt");
              }}
            >
              {t("change")}
            </Button>
          </div>
          {/* biome-ignore lint/a11y/useMediaCaption: the transcript below is the caption */}
          {fileUrl && !result ? <audio src={fileUrl} controls className="w-full" /> : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.lang}>{t("language")}</Label>
              <Select value={language} onValueChange={setLanguage}>
                <SelectTrigger id={ids.lang}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">{t("autoDetect")}</SelectItem>
                  {LANGUAGES.map(([code, name]) => (
                    <SelectItem key={code} value={code} lang={code}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.terms}>{t("keyterms")}</Label>
              <Input
                id={ids.terms}
                value={keyterms}
                onChange={(e) => setKeyterms(e.target.value)}
                placeholder="OpenSwar, Kubernetes"
                aria-describedby={ids.termsHint}
              />
              <FieldHint id={ids.termsHint}>{t("keytermsHint")}</FieldHint>
            </div>
          </div>
          <div className="flex items-start justify-between gap-4">
            <div className="flex flex-col gap-1">
              <Label htmlFor={ids.redact}>{t("redact")}</Label>
              <FieldHint id={ids.redactHint}>{t("redactHint")}</FieldHint>
            </div>
            <Switch
              id={ids.redact}
              checked={redact}
              onCheckedChange={setRedact}
              aria-describedby={ids.redactHint}
            />
          </div>
          <div className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-4">
              <div className="flex flex-col gap-1">
                <Label htmlFor={ids.diarize}>{t("diarize")}</Label>
                <FieldHint id={ids.diarizeHint}>{t("diarizeHint")}</FieldHint>
              </div>
              <Switch
                id={ids.diarize}
                checked={diarize}
                onCheckedChange={setDiarize}
                aria-describedby={ids.diarizeHint}
              />
            </div>
            {diarize ? (
              <div className="flex items-center justify-between gap-4">
                <Label htmlFor={ids.speakers}>{t("speakerCount")}</Label>
                <Select value={speakers} onValueChange={setSpeakers}>
                  <SelectTrigger id={ids.speakers} className="w-52 whitespace-nowrap">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">{t("speakersAuto")}</SelectItem>
                    {["1", "2", "3", "4", "5", "6", "8", "10"].map((n) => (
                      <SelectItem key={n} value={n}>
                        {n}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            <div className="flex items-start justify-between gap-4">
              <div className="flex flex-col gap-1">
                <Label htmlFor={ids.events}>{t("tagEvents")}</Label>
                <FieldHint id={ids.eventsHint}>{t("tagEventsHint")}</FieldHint>
              </div>
              <Switch
                id={ids.events}
                checked={tagEvents}
                onCheckedChange={setTagEvents}
                aria-describedby={ids.eventsHint}
              />
            </div>
          </div>
          <div className="flex justify-end">
            <Button onClick={transcribe} loading={busy}>
              {uploaded !== null
                ? t("uploading", { percent: uploaded })
                : queued
                  ? t("queued")
                  : busy
                    ? t("transcribing")
                    : t("transcribe")}
            </Button>
          </div>
        </Card>
      )}

      {pending ? (
        <p role="status" className="rounded-md bg-surface-2 px-3 py-2 text-sm">
          {pendingResult
            ? t("pendingReady", { name: pending.name })
            : t("pendingRunning", { name: pending.name })}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm">
          {error}
        </p>
      ) : null}

      {result && file && fileUrl ? (
        <section aria-labelledby="transcript" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 id="transcript" className="text-base font-semibold">
                {t("transcript")}
              </h2>
              <p className="text-xs text-fg-muted">
                {t("detected", { language: result.language, duration: result.duration })}
                {result.speakers ? ` · ${t("speakersFound", { count: result.speakers })}` : null}
              </p>
            </div>
            {redacted ? (
              <Button variant="outline" size="sm" loading={bleeping} onClick={downloadBleeped}>
                <AudioLinesIcon aria-hidden />
                {t("downloadBleeped")}
              </Button>
            ) : null}
          </div>
          <TranscriptEditor
            key={fileUrl}
            initial={fromVerbose(result, (i) => t("speakerName", { n: i + 1 }))}
            file={file}
            src={fileUrl}
            duration={result.duration}
            language={result.language}
            title={base}
            events={result.audio_events ?? []}
            {...(historyId
              ? {
                  onSave: (cues) =>
                    saveTranscript(
                      historyId,
                      toVerbose(cues, {
                        language: result.language,
                        duration: result.duration,
                        ...(result.audio_events ? { events: result.audio_events } : {}),
                      }),
                    ),
                }
              : {})}
          />
        </section>
      ) : null}
    </div>
  );
}
