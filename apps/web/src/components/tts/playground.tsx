// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import {
  Button,
  Card,
  EmptyState,
  Label,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Textarea,
} from "@swar/ui";
import { AudioLinesIcon, DownloadIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { fetchHistory } from "@/lib/history";
import { type DictionarySummary, listDictionaries } from "@/lib/pronunciation";
import { SchemaControls, type Settings, schemaDefaults } from "../schema-controls";
import { EffectsControls, type EffectsValue, effectsBody, NO_EFFECTS } from "./effects-controls";

interface Voice {
  voice_id: string;
  engine_id: string;
  name: string;
  language: string | null;
  gender: "female" | "male" | null;
}

interface Model {
  id: string;
  name: string;
  capabilities: string[];
  settings_schema: Record<string, unknown>;
}

interface Clip {
  id: string;
  /** Object URL for clips made this session, or the history audio URL. */
  url: string;
  /** Saved clips download from history; unsaved ones from their object URL. */
  downloadHref: string;
  text: string;
  voice: string;
  format: string;
}

const MAX_CLIPS = 20;

const MAX_CHARS = 5000;
const FORMATS = ["mp3", "wav", "opus", "flac", "m4a"] as const;
type Format = (typeof FORMATS)[number];
const KNOWN_LANGUAGES = ["en-US", "en-GB", "es", "fr", "hi", "it", "ja", "pt-BR", "zh"] as const;

const NO_DICTIONARY = "none";

async function problemDetail(res: Response): Promise<string> {
  try {
    const body = await res.json();
    return body.detail ?? body.title ?? res.statusText;
  } catch {
    return res.statusText;
  }
}

export function TtsPlayground() {
  const t = useTranslations("ttsPlayground");
  const ids = {
    text: useId(),
    voice: useId(),
    model: useId(),
    format: useId(),
    dictionary: useId(),
  };
  const [text, setText] = useState("");
  const [models, setModels] = useState<Model[]>([]);
  const [voices, setVoices] = useState<Voice[]>([]);
  const [modelId, setModelId] = useState<string>("");
  const [voiceId, setVoiceId] = useState<string>("");
  const [format, setFormat] = useState<Format>("mp3");
  const [settings, setSettings] = useState<Settings>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clips, setClips] = useState<Clip[]>([]);
  const [dictionaries, setDictionaries] = useState<DictionarySummary[]>([]);
  const [dictionaryId, setDictionaryId] = useState<string>(NO_DICTIONARY);
  const [effects, setEffects] = useState<EffectsValue>(NO_EFFECTS);
  const player = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    // Dictionaries need a workspace; without one the picker stays hidden.
    listDictionaries().then((r) => {
      if (r.status === "ok") setDictionaries(r.data);
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetch("/v1/models"), fetch("/v1/voices")])
      .then(async ([m, v]) => {
        if (!m.ok) throw new Error(await problemDetail(m));
        if (!v.ok) throw new Error(await problemDetail(v));
        const tts = ((await m.json()).data as Model[]).filter((x) =>
          x.capabilities.includes("tts"),
        );
        const list = (await v.json()).voices as Voice[];
        if (cancelled) return;
        setModels(tts);
        setVoices(list);
        const first = tts[0];
        if (first) {
          setModelId(first.id);
          setSettings(schemaDefaults(first.settings_schema));
        }
        setVoiceId(
          list.find((x) => x.voice_id === "af_heart")?.voice_id ?? list[0]?.voice_id ?? "",
        );
      })
      .catch(() => !cancelled && setError(t("loadError")));
    return () => {
      cancelled = true;
    };
  }, [t]);

  // Saved generations (absent in local mode, where clips live only for this session).
  useEffect(() => {
    let cancelled = false;
    fetchHistory({ kind: "tts", limit: MAX_CLIPS }).then((page) => {
      if (cancelled || page.status !== "ok") return;
      const saved: Clip[] = page.data.map((item) => ({
        id: item.id,
        url: item.audio_url,
        downloadHref: `${item.audio_url}?download=1`,
        text: item.text,
        voice: item.voice_id ?? item.model,
        format: item.format,
      }));
      setClips((prev) => {
        const seen = new Set(prev.map((c) => c.id));
        return [...prev, ...saved.filter((c) => !seen.has(c.id))].slice(0, MAX_CLIPS);
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Revoke object URLs when the component unmounts.
  const clipsRef = useRef(clips);
  clipsRef.current = clips;
  useEffect(
    () => () => {
      for (const c of clipsRef.current) if (c.url.startsWith("blob:")) URL.revokeObjectURL(c.url);
    },
    [],
  );

  const model = models.find((m) => m.id === modelId);
  const modelVoices = useMemo(
    () => voices.filter((v) => v.engine_id === modelId),
    [voices, modelId],
  );
  const grouped = useMemo(() => {
    const groups = new Map<string, Voice[]>();
    for (const v of modelVoices) {
      const key = (KNOWN_LANGUAGES as readonly string[]).includes(v.language ?? "")
        ? (v.language as string)
        : "other";
      groups.set(key, [...(groups.get(key) ?? []), v]);
    }
    return [...groups.entries()];
  }, [modelVoices]);

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/v1/audio/speech", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: modelId,
          voice: voiceId,
          input: text,
          response_format: format,
          settings,
          ...(dictionaryId !== NO_DICTIONARY ? { pronunciation_dictionaries: [dictionaryId] } : {}),
          effects: effectsBody(effects),
        }),
      });
      if (!res.ok) throw new Error(await problemDetail(res));
      const url = URL.createObjectURL(await res.blob());
      const savedId = res.headers.get("x-swar-history-item-id");
      const clip: Clip = {
        id: savedId ?? crypto.randomUUID(),
        url,
        downloadHref: savedId ? `/v1/history/${savedId}/audio?download=1` : url,
        text,
        voice: voiceId,
        format,
      };
      setClips((prev) => [clip, ...prev].slice(0, MAX_CLIPS));
      if (player.current) {
        player.current.src = url;
        player.current.play().catch(() => {});
      }
    } catch (e) {
      setError(`${t("error")}: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  const canGenerate = text.trim().length > 0 && voiceId && modelId && !busy;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_300px]">
      <div className="flex min-w-0 flex-col gap-4">
        <Card className="flex flex-col overflow-hidden">
          <Label htmlFor={ids.text} className="sr-only">
            {t("textLabel")}
          </Label>
          <Textarea
            id={ids.text}
            value={text}
            maxLength={MAX_CHARS}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canGenerate) void generate();
            }}
            placeholder={t("placeholder")}
            className="min-h-72 resize-none rounded-none border-0 bg-transparent p-5 text-base focus-visible:ring-0"
          />
          <div className="flex items-center justify-between gap-3 border-t border-border bg-surface-2/50 px-4 py-3">
            <span className="text-xs text-fg-muted tabular-nums">
              {t("characters", { count: text.length, max: MAX_CHARS })}
            </span>
            <Button onClick={generate} disabled={!canGenerate} loading={busy}>
              {busy ? t("generating") : t("generate")}
            </Button>
          </div>
        </Card>
        {error ? (
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm">
            {error}
          </p>
        ) : null}
        {/* biome-ignore lint/a11y/useMediaCaption: generated speech has no caption track; the text is shown alongside */}
        <audio ref={player} controls className="w-full" hidden={clips.length === 0} />
        <section aria-labelledby="tts-history" className="flex flex-col gap-2">
          <h2 id="tts-history" className="text-sm font-medium text-fg-muted">
            {t("history")}
          </h2>
          {clips.length === 0 ? (
            <EmptyState icon={AudioLinesIcon} title={t("historyEmpty")} className="py-10" />
          ) : (
            <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
              {clips.map((clip) => (
                <li key={clip.id} className="flex items-center gap-3 px-4 py-3">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      if (!player.current) return;
                      player.current.src = clip.url;
                      player.current.play().catch(() => {});
                    }}
                  >
                    {t("play")}
                  </Button>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{clip.text}</p>
                    <p className="text-xs text-fg-muted">
                      {clip.voice} · {clip.format.toUpperCase()}
                    </p>
                  </div>
                  <Button asChild variant="ghost" size="icon-sm">
                    <a
                      href={clip.downloadHref}
                      download={`swar-${clip.voice}.${clip.format}`}
                      aria-label={t("download")}
                    >
                      <DownloadIcon aria-hidden />
                    </a>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <aside className="flex flex-col gap-5 rounded-lg border border-border bg-surface p-5 lg:self-start">
        <div className="flex flex-col gap-2">
          <Label htmlFor={ids.voice}>{t("voice")}</Label>
          <Select value={voiceId} onValueChange={setVoiceId} disabled={modelVoices.length === 0}>
            <SelectTrigger id={ids.voice}>
              <SelectValue placeholder={t("noVoices")} />
            </SelectTrigger>
            <SelectContent>
              {grouped.map(([lang, list]) => (
                <SelectGroup key={lang}>
                  <div className="px-2 pt-2 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">
                    {t(`languages.${lang as (typeof KNOWN_LANGUAGES)[number] | "other"}`)}
                  </div>
                  {list.map((v) => (
                    <SelectItem key={v.voice_id} value={v.voice_id}>
                      {v.name}
                      {v.gender ? <span className="text-fg-muted"> · {t(v.gender)}</span> : null}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={ids.model}>{t("model")}</Label>
          <Select
            value={modelId}
            onValueChange={(id) => {
              setModelId(id);
              setSettings(schemaDefaults(models.find((m) => m.id === id)?.settings_schema));
            }}
          >
            <SelectTrigger id={ids.model}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {models.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-2">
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
        {dictionaries.length > 0 ? (
          <div className="flex flex-col gap-2">
            <Label htmlFor={ids.dictionary}>{t("dictionary")}</Label>
            <Select value={dictionaryId} onValueChange={setDictionaryId}>
              <SelectTrigger id={ids.dictionary}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_DICTIONARY}>{t("noDictionary")}</SelectItem>
                {dictionaries.map((d) => (
                  <SelectItem key={d.id} value={d.id}>
                    {d.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        <Separator />
        <div className="flex flex-col gap-3">
          <h2 className="text-sm font-medium">{t("effectsTitle")}</h2>
          <EffectsControls value={effects} onChange={setEffects} />
        </div>
        {model && Object.keys((model.settings_schema.properties as object) ?? {}).length > 0 ? (
          <>
            <Separator />
            <div className="flex flex-col gap-3">
              <h2 className="text-sm font-medium">{t("settings")}</h2>
              <SchemaControls
                schema={model.settings_schema}
                value={settings}
                onChange={setSettings}
              />
            </div>
          </>
        ) : null}
      </aside>
    </div>
  );
}
