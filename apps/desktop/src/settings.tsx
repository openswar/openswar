// SPDX-License-Identifier: AGPL-3.0-or-later
// Settings window. Every change is applied and saved at once.
import {
  FieldHint,
  Kbd,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@swar/ui";
import { type ReactNode, useEffect, useId, useState } from "react";
import { useTranslations } from "use-intl";
import {
  type AppSettings,
  getSettings,
  listMicrophones,
  setupStatus,
  updateSettings,
} from "./tauri";

/** Stands for null, which a select cannot hold. */
const AUTO = "auto";
/** A selection of what Whisper understands; "detect" covers the rest. */
const LANGUAGES = "en hi bn gu kn ml mr pa ta te ur ar de es fr id it ja ko pt ru tr zh".split(" ");

/** The language's own name for itself. */
function languageName(code: string): string {
  return new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;
}

function Row({
  label,
  hint,
  control,
}: {
  label: ReactNode;
  hint?: ReactNode;
  control: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-6 border-b border-border py-3 last:border-0">
      <div className="flex flex-col gap-0.5">
        <Label htmlFor={id}>{label}</Label>
        {hint ? <FieldHint>{hint}</FieldHint> : null}
      </div>
      <div className="shrink-0">{control(id)}</div>
    </div>
  );
}

function Choice({
  id,
  value,
  auto,
  options,
  onChange,
}: {
  id: string;
  value: string | null;
  auto: string;
  options: { value: string; label: string }[];
  onChange: (value: string | null) => void;
}) {
  return (
    <Select value={value ?? AUTO} onValueChange={(v) => onChange(v === AUTO ? null : v)}>
      <SelectTrigger id={id} className="w-64">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={AUTO}>{auto}</SelectItem>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function SettingsWindow() {
  const t = useTranslations("desktopSettings");
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [microphones, setMicrophones] = useState<string[]>([]);
  const [shortcut, setShortcut] = useState("Fn");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    // Again on focus: the tray menu can change settings, and microphones come and go.
    const refresh = () => {
      getSettings().then(setSettings, () => setFailed(true));
      listMicrophones().then(setMicrophones, () => setFailed(true));
    };
    refresh();
    setupStatus().then(
      (s) => setShortcut(!s || s.needsPermissions ? "Fn" : "Ctrl+Shift+Space"),
      () => setFailed(true),
    );
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);

  if (!settings) {
    return failed ? (
      <p role="alert" className="p-6 text-danger">
        {t("failed")}
      </p>
    ) : null;
  }

  const change = async (part: Partial<AppSettings>) => {
    const before = settings;
    const next = { ...settings, ...part };
    setSettings(next);
    try {
      setSettings(await updateSettings(next));
      setFailed(false);
    } catch {
      setSettings(before);
      setFailed(true);
    }
  };
  // A chosen microphone stays in the list while it is unplugged.
  const names = [...new Set([...microphones, settings.microphone ?? ""])].filter(Boolean);
  const toggles = ["showBar", "sounds", "startAtLogin"] as const;

  return (
    <div className="h-full overflow-y-auto bg-bg px-6 py-5">
      <h1 className="pb-4 text-xl font-semibold tracking-tight">{t("title")}</h1>
      <Row label={t("shortcut")} hint={t("shortcutHint")} control={() => <Kbd>{shortcut}</Kbd>} />
      <Row
        label={t("language")}
        hint={t("languageHint")}
        control={(id) => (
          <Choice
            id={id}
            value={settings.language}
            auto={t("autoDetect")}
            options={LANGUAGES.map((code) => ({ value: code, label: languageName(code) }))}
            onChange={(language) => void change({ language })}
          />
        )}
      />
      <Row
        label={t("microphone")}
        control={(id) => (
          <Choice
            id={id}
            value={settings.microphone}
            auto={t("systemDefault")}
            options={names.map((name) => ({ value: name, label: name }))}
            onChange={(microphone) => void change({ microphone })}
          />
        )}
      />
      {toggles.map((key) => (
        <Row
          key={key}
          label={t(key)}
          control={(id) => (
            <Switch
              id={id}
              checked={settings[key]}
              onCheckedChange={(on) => void change({ [key]: on })}
            />
          )}
        />
      ))}
      {failed ? (
        <p role="alert" className="pt-3 text-sm text-danger">
          {t("failed")}
        </p>
      ) : null}
    </div>
  );
}
