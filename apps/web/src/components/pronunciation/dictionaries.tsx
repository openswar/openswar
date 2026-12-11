// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import {
  Badge,
  Button,
  Card,
  cn,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
  EmptyState,
  FieldHint,
  Input,
  Label,
  Spinner,
  Switch,
  Textarea,
} from "@swar/ui";
import {
  BookAIcon,
  DownloadIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  cleanRules,
  createDictionary,
  type Dictionary,
  type DictionarySummary,
  deleteDictionary,
  getDictionary,
  importDictionary,
  type ListResult,
  listDictionaries,
  type Preview,
  type PronunciationRule,
  plsUrl,
  previewDictionaries,
  updateDictionary,
} from "@/lib/pronunciation";

const MAX_PLS_BYTES = 5_000_000;
/** Segments with their start offset in the text, a stable key. */
function withOffsets(segments: Preview["segments"] & object) {
  let at = 0;
  return segments.map((s) => {
    const out = { ...s, at };
    at += s.text.length;
    return out;
  });
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function NewDictionary({ onCreate }: { onCreate: (name: string) => Promise<void> }) {
  const t = useTranslations("pronunciationPage");
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setName("");
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm">
          <PlusIcon aria-hidden />
          {t("new")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await onCreate(name.trim());
              setOpen(false);
              setName("");
            } finally {
              setBusy(false);
            }
          }}
        >
          <DialogTitle>{t("newTitle")}</DialogTitle>
          <DialogDescription>{t("newBody")}</DialogDescription>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="dict-name">{t("name")}</Label>
            <Input
              id="dict-name"
              value={name}
              maxLength={100}
              autoFocus
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                {t("cancel")}
              </Button>
            </DialogClose>
            <Button type="submit" loading={busy} disabled={!name.trim()}>
              {t("create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeleteDictionary({ name, onConfirm }: { name: string; onConfirm: () => Promise<void> }) {
  const t = useTranslations("pronunciationPage");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <Trash2Icon aria-hidden />
          {t("delete")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{t("deleteTitle", { name })}</DialogTitle>
        <DialogDescription>{t("deleteBody")}</DialogDescription>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="ghost">{t("cancel")}</Button>
          </DialogClose>
          <Button
            variant="danger"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
                setOpen(false);
              } finally {
                setBusy(false);
              }
            }}
          >
            {t("delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RuleRow({
  rule,
  index,
  onChange,
  onRemove,
}: {
  rule: PronunciationRule;
  index: number;
  onChange: (rule: PronunciationRule) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("pronunciationPage");
  const n = index + 1;
  return (
    <li className="grid grid-cols-[1fr_auto] gap-2 px-3 py-2.5 sm:grid-cols-[1fr_1fr_1fr_auto_auto] sm:items-center">
      <Input
        aria-label={t("graphemeLabel", { n })}
        placeholder={t("grapheme")}
        value={rule.grapheme}
        maxLength={200}
        onChange={(e) => onChange({ ...rule, grapheme: e.target.value })}
        className="col-span-2 sm:col-span-1"
      />
      <Input
        aria-label={t("aliasLabel", { n })}
        placeholder={t("alias")}
        value={rule.alias ?? ""}
        maxLength={500}
        onChange={(e) => onChange({ ...rule, alias: e.target.value })}
      />
      <Input
        aria-label={t("phonemeLabel", { n })}
        placeholder={t("phoneme")}
        value={rule.phoneme ?? ""}
        maxLength={500}
        lang="und-fonipa"
        onChange={(e) => onChange({ ...rule, phoneme: e.target.value })}
        className="font-mono"
      />
      <div className="flex items-center gap-2 whitespace-nowrap text-xs text-fg-muted">
        <Switch
          checked={rule.case_sensitive ?? false}
          onCheckedChange={(on) => onChange({ ...rule, case_sensitive: on })}
          aria-label={t("caseLabel", { n })}
        />
        <span aria-hidden className="sm:hidden">
          {t("caseSensitive")}
        </span>
      </div>
      <Button variant="ghost" size="icon-sm" aria-label={t("removeRule", { n })} onClick={onRemove}>
        <XIcon aria-hidden />
      </Button>
    </li>
  );
}

function TryIt({ dictionaryId, dirty }: { dictionaryId: string; dirty: boolean }) {
  const t = useTranslations("pronunciationPage");
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<"preview" | "listen" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const url = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (url.current) URL.revokeObjectURL(url.current);
    },
    [],
  );

  async function run(kind: "preview" | "listen") {
    setBusy(kind);
    setError(null);
    try {
      setPreview(await previewDictionaries(text, [dictionaryId]));
      if (kind === "listen") {
        const res = await fetch("/v1/audio/speech", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "tts-1",
            voice: "af_heart",
            input: text,
            response_format: "mp3",
            store: false,
            pronunciation_dictionaries: [dictionaryId],
          }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { detail?: string };
          throw new Error(body.detail ?? res.statusText);
        }
        if (url.current) URL.revokeObjectURL(url.current);
        url.current = URL.createObjectURL(await res.blob());
        if (audio.current) {
          audio.current.src = url.current;
          await audio.current.play().catch(() => {});
        }
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="flex flex-col gap-3 p-4">
      <div>
        <h3 className="text-sm font-medium">{t("tryTitle")}</h3>
        <FieldHint>{dirty ? t("tryUnsaved") : t("tryHint")}</FieldHint>
      </div>
      <Textarea
        aria-label={t("tryTitle")}
        value={text}
        maxLength={2000}
        rows={3}
        placeholder={t("tryPlaceholder")}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          size="sm"
          loading={busy === "preview"}
          disabled={!text.trim() || busy !== null}
          onClick={() => run("preview")}
        >
          {t("preview")}
        </Button>
        <Button
          size="sm"
          loading={busy === "listen"}
          disabled={!text.trim() || busy !== null}
          onClick={() => run("listen")}
        >
          <PlayIcon aria-hidden />
          {t("listen")}
        </Button>
        {/* biome-ignore lint/a11y/useMediaCaption: the text being spoken is shown above */}
        <audio ref={audio} hidden />
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {preview && (
        <div className="flex flex-col gap-1.5 rounded-md bg-surface-2 px-3 py-2 text-sm">
          <p className="text-xs text-fg-muted">{t("matches", { count: preview.matches })}</p>
          <p className="leading-relaxed">
            {preview.segments
              ? withOffsets(preview.segments).map(({ at, text, phonemes }) =>
                  phonemes ? (
                    <mark
                      key={`p${at}`}
                      className="rounded bg-accent-soft px-0.5 text-fg"
                      title={phonemes}
                    >
                      {text} <span className="font-mono text-xs text-fg-muted">/{phonemes}/</span>
                    </mark>
                  ) : (
                    <span key={`t${at}`}>{text}</span>
                  ),
                )
              : preview.text}
          </p>
        </div>
      )}
    </Card>
  );
}

function Editor({
  dictionary,
  onSaved,
  onDeleted,
}: {
  dictionary: Dictionary;
  onSaved: (d: Dictionary) => void;
  onDeleted: () => Promise<void>;
}) {
  const t = useTranslations("pronunciationPage");
  const [name, setName] = useState(dictionary.name);
  const [rules, setRules] = useState<PronunciationRule[]>(dictionary.rules);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cleaned = cleanRules(rules);
  const dirty =
    name.trim() !== dictionary.name ||
    JSON.stringify(cleaned) !== JSON.stringify(cleanRules(dictionary.rules));
  const incomplete = rules.length - cleaned.length;

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const rulesChanged = JSON.stringify(cleaned) !== JSON.stringify(cleanRules(dictionary.rules));
      const saved = await updateDictionary(dictionary.id, {
        ...(name.trim() !== dictionary.name ? { name: name.trim() } : {}),
        ...(rulesChanged ? { rules: cleaned } : {}),
      });
      setRules(saved.rules);
      onSaved(saved);
    } catch (e) {
      setError(message(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card className="flex flex-col">
        <div className="flex flex-wrap items-end gap-3 border-b border-border p-4">
          <div className="flex min-w-48 flex-1 flex-col gap-1.5">
            <Label htmlFor="dict-edit-name">{t("name")}</Label>
            <Input
              id="dict-edit-name"
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" asChild>
              <a href={plsUrl(dictionary.id)} download>
                <DownloadIcon aria-hidden />
                {t("export")}
              </a>
            </Button>
            <DeleteDictionary name={dictionary.name} onConfirm={onDeleted} />
          </div>
        </div>
        <div className="hidden grid-cols-[1fr_1fr_1fr_auto_auto] gap-2 px-3 pt-3 text-xs font-medium text-fg-muted sm:grid">
          <span>{t("grapheme")}</span>
          <span>{t("alias")}</span>
          <span>{t("phoneme")}</span>
          <span>{t("caseShort")}</span>
          <span className="w-8" />
        </div>
        {rules.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-fg-muted">{t("noRules")}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border">
            {rules.map((rule, i) => (
              <RuleRow
                // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place
                key={i}
                rule={rule}
                index={i}
                onChange={(next) => setRules((prev) => prev.map((r, j) => (j === i ? next : r)))}
                onRemove={() => setRules((prev) => prev.filter((_, j) => j !== i))}
              />
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-3 border-t border-border p-4">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setRules((prev) => [...prev, { grapheme: "" }])}
          >
            <PlusIcon aria-hidden />
            {t("addRule")}
          </Button>
          <FieldHint className="flex-1">
            {incomplete > 0 ? t("incomplete", { count: incomplete }) : t("rulesHint")}
          </FieldHint>
          <Button size="sm" loading={saving} disabled={!dirty || !name.trim()} onClick={save}>
            {t("save")}
          </Button>
        </div>
        {error && (
          <p role="alert" className="px-4 pb-4 text-sm text-danger">
            {error}
          </p>
        )}
      </Card>
      <TryIt dictionaryId={dictionary.id} dirty={dirty} />
    </div>
  );
}

export function PronunciationDictionaries() {
  const t = useTranslations("pronunciationPage");
  const tPage = useTranslations("pages.pronunciation");
  const format = useFormatter();
  const [list, setList] = useState<ListResult | null>(null);
  const [selected, setSelected] = useState<Dictionary | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => setList(await listDictionaries()), []);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function open(id: string) {
    setLoadingId(id);
    try {
      setSelected(await getDictionary(id));
    } catch (e) {
      setNotice({ tone: "error", text: message(e) });
    } finally {
      setLoadingId(null);
    }
  }

  async function create(name: string) {
    try {
      const d = await createDictionary({ name });
      await refresh();
      setSelected(d);
      setNotice(null);
    } catch (e) {
      setNotice({ tone: "error", text: message(e) });
    }
  }

  async function importFile(file: File) {
    setImporting(true);
    setNotice(null);
    try {
      if (file.size > MAX_PLS_BYTES) throw new Error(t("tooLarge"));
      const name = file.name.replace(/\.[^.]+$/, "").slice(0, 100) || "Imported";
      const d = await importDictionary({ name, pls: await file.text() });
      await refresh();
      setSelected(d);
      setNotice({
        tone: "ok",
        text: t("imported", { name: d.name, rules: d.rule_count, skipped: d.skipped }),
      });
    } catch (e) {
      setNotice({ tone: "error", text: message(e) });
    } finally {
      setImporting(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  if (!list) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }
  if (list.status !== "ok") {
    return (
      <p
        role={list.status === "error" ? "alert" : undefined}
        className="rounded-md border border-border bg-surface-2 px-4 py-3 text-sm"
      >
        {t(list.status === "error" ? "loadError" : list.status)}
      </p>
    );
  }

  const toolbar = (
    <div className="flex flex-wrap gap-2">
      <NewDictionary onCreate={create} />
      <Button
        variant="outline"
        size="sm"
        loading={importing}
        onClick={() => fileInput.current?.click()}
      >
        <UploadIcon aria-hidden />
        {t("import")}
      </Button>
      <input
        ref={fileInput}
        type="file"
        accept=".pls,.xml,application/pls+xml,application/xml,text/xml"
        className="hidden"
        aria-label={t("import")}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void importFile(file);
        }}
      />
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      {toolbar}
      {notice && (
        <p
          role={notice.tone === "error" ? "alert" : "status"}
          className={cn(
            "rounded-md border px-4 py-2.5 text-sm",
            notice.tone === "error"
              ? "border-danger/40 bg-danger-soft"
              : "border-border bg-surface-2",
          )}
        >
          {notice.text}
        </p>
      )}
      {list.data.length === 0 ? (
        <EmptyState
          icon={BookAIcon}
          title={tPage("emptyTitle")}
          description={tPage("emptyBody")}
          className="rounded-lg border border-border py-16"
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
          <nav aria-label={t("listLabel")}>
            <ul className="flex flex-col gap-1">
              {list.data.map((d: DictionarySummary) => (
                <li key={d.id}>
                  <button
                    type="button"
                    aria-current={selected?.id === d.id ? "true" : undefined}
                    onClick={() => open(d.id)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-surface-2",
                      selected?.id === d.id && "bg-surface-2 font-medium",
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{d.name}</span>
                    {loadingId === d.id ? (
                      <Spinner className="size-3.5" />
                    ) : (
                      <Badge>{format.number(d.rule_count)}</Badge>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          {selected ? (
            <Editor
              key={`${selected.id}:${selected.version}:${selected.updated_at}`}
              dictionary={selected}
              onSaved={(d) => {
                setSelected(d);
                void refresh();
              }}
              onDeleted={async () => {
                try {
                  await deleteDictionary(selected.id);
                  setSelected(null);
                  setNotice(null);
                  await refresh();
                } catch (e) {
                  setNotice({ tone: "error", text: message(e) });
                }
              }}
            />
          ) : (
            <p className="rounded-lg border border-dashed border-border px-4 py-12 text-center text-sm text-fg-muted">
              {t("pick")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
