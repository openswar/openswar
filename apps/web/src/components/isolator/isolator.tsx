// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import {
  Button,
  Card,
  cn,
  FieldHint,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from "@swar/ui";
import { DownloadIcon, SparklesIcon, UploadIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState } from "react";

/** Noise-removal presets → the engine's attenuation limit in dB (0 = no limit). */
export const STRENGTHS = { max: 0, strong: 24, gentle: 12 } as const;
type Strength = keyof typeof STRENGTHS;
const FORMATS = ["mp3", "wav", "flac", "m4a"] as const;
type Format = (typeof FORMATS)[number];

interface Result {
  url: string;
  name: string;
}

async function problemDetail(res: Response): Promise<string> {
  try {
    const body = await res.json();
    return body.detail ?? body.title ?? res.statusText;
  } catch {
    return res.statusText;
  }
}

/** "interview.m4a" → "interview (isolated).mp3" */
export const isolatedName = (source: string, format: string) =>
  `${source.replace(/\.[^.]+$/, "") || "audio"} (isolated).${format}`;

export function Isolator() {
  const t = useTranslations("isolatorPage");
  const ids = { file: useId(), strength: useId(), format: useId() };
  const [file, setFile] = useState<File | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [strength, setStrength] = useState<Strength>("max");
  const [format, setFormat] = useState<Format>("mp3");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [dragging, setDragging] = useState(false);

  // Object URLs are released when replaced and on unmount.
  useEffect(() => () => void (sourceUrl && URL.revokeObjectURL(sourceUrl)), [sourceUrl]);
  useEffect(() => () => void (result && URL.revokeObjectURL(result.url)), [result]);

  function choose(next: File | undefined) {
    if (!next) return;
    setFile(next);
    setSourceUrl(URL.createObjectURL(next));
    setResult(null);
    setError(null);
  }

  async function isolate() {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      // Fields go before the file: the server reads fields that precede it.
      const form = new FormData();
      form.append("response_format", format);
      form.append("attenuation_limit_db", String(STRENGTHS[strength]));
      form.append("file", file, file.name);
      const res = await fetch("/v1/audio/isolation", { method: "POST", body: form });
      if (res.status === 413) throw new Error(t("tooLarge"));
      if (!res.ok) throw new Error(await problemDetail(res));
      const blob = await res.blob();
      setResult({ url: URL.createObjectURL(blob), name: isolatedName(file.name, format) });
    } catch (e) {
      setError(t("error", { reason: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Card className="flex flex-col gap-4 p-4">
        <label
          htmlFor={ids.file}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            choose(e.dataTransfer.files[0]);
          }}
          className={cn(
            "flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm hover:bg-surface-2",
            dragging && "border-accent bg-accent-soft",
          )}
        >
          <UploadIcon aria-hidden className="size-6 text-fg-muted" />
          <span className="font-medium">{file ? file.name : t("upload")}</span>
          <span className="text-xs text-fg-muted">{file ? t("replace") : t("uploadHint")}</span>
        </label>
        <input
          id={ids.file}
          type="file"
          accept="audio/*,video/*"
          className="sr-only"
          onChange={(e) => {
            choose(e.target.files?.[0]);
            e.target.value = "";
          }}
        />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.strength}>{t("strength")}</Label>
            <Select value={strength} onValueChange={(v) => setStrength(v as Strength)}>
              <SelectTrigger id={ids.strength}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(STRENGTHS) as Strength[]).map((s) => (
                  <SelectItem key={s} value={s}>
                    {t(`strengths.${s}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldHint>{t("strengthHint")}</FieldHint>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={ids.format}>{t("format")}</Label>
            <Select value={format} onValueChange={(v) => setFormat(v as Format)}>
              <SelectTrigger id={ids.format}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FORMATS.map((f) => (
                  <SelectItem key={f} value={f}>
                    {f.toUpperCase()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="flex items-center justify-end gap-3">
          {busy ? (
            <span className="flex items-center gap-2 text-sm text-fg-muted">
              <Spinner /> {t("working")}
            </span>
          ) : null}
          <Button disabled={!file || busy} onClick={isolate}>
            <SparklesIcon aria-hidden />
            {t("isolate")}
          </Button>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </Card>

      {sourceUrl ? (
        <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Card className="flex flex-col gap-2 p-4">
            <div className="flex min-h-8 items-center">
              <h2 className="text-sm font-medium">{t("original")}</h2>
            </div>
            {/* biome-ignore lint/a11y/useMediaCaption: user-supplied audio has no captions */}
            <audio src={sourceUrl} controls className="w-full" />
          </Card>
          <Card className={cn("flex flex-col gap-2 p-4", !result && "opacity-60")}>
            <div className="flex min-h-8 items-center justify-between gap-2">
              <h2 className="text-sm font-medium">{t("isolated")}</h2>
              {result ? (
                <Button asChild variant="ghost" size="sm">
                  <a href={result.url} download={result.name}>
                    <DownloadIcon aria-hidden />
                    {t("download")}
                  </a>
                </Button>
              ) : null}
            </div>
            {result ? (
              // biome-ignore lint/a11y/useMediaCaption: isolated copy of user-supplied audio
              <audio src={result.url} controls className="w-full" />
            ) : (
              <div className="h-[54px] rounded-md bg-surface-2" />
            )}
          </Card>
        </section>
      ) : null}
    </div>
  );
}
