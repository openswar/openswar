// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import { Button, FieldHint, Input, Label, Switch } from "@swar/ui";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";

export const SCOPES = [
  "audio",
  "audit",
  "history",
  "models:read",
  "pronunciation",
  "usage",
  "voices",
  "webhooks",
  "workspace:read",
] as const;
export type Scope = (typeof SCOPES)[number];

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  service_account_id: string | null;
  created_by: { id: string; email: string } | null;
  status: "active" | "creator_left" | "service_account_disabled";
  limits: KeyCaps;
}

/** Caps on one key, on top of the workspace's limits; null = no cap. */
export interface KeyCaps {
  requests_per_minute: number | null;
  tts_characters: number | null;
  stt_seconds: number | null;
}

export const CAP_FIELDS = ["requests_per_minute", "tts_characters", "stt_seconds"] as const;
export type CapField = (typeof CAP_FIELDS)[number];
/** Form values: strings as typed, "" = no cap. */
export type CapDraft = Record<CapField, string>;

export const draftOf = (caps: KeyCaps | null): CapDraft => ({
  requests_per_minute: caps?.requests_per_minute?.toString() ?? "",
  tts_characters: caps?.tts_characters?.toString() ?? "",
  stt_seconds: caps?.stt_seconds?.toString() ?? "",
});

/** A positive whole number, null for blank, or undefined when invalid. */
export function parseCap(value: string): number | null | undefined {
  const v = value.trim().replaceAll(",", "").replaceAll("_", "");
  if (!v) return null;
  if (!/^\d+$/.test(v)) return undefined;
  const n = Number(v);
  return n >= 1 && Number.isSafeInteger(n) ? n : undefined;
}

/** Caps for the API, or null when a field is invalid. */
export function capsOf(draft: CapDraft): KeyCaps | null {
  const out = {} as KeyCaps;
  for (const f of CAP_FIELDS) {
    const n = parseCap(draft[f]);
    if (n === undefined) return null;
    out[f] = n;
  }
  return out;
}

export const hasCaps = (caps: KeyCaps | null | undefined) =>
  !!caps && CAP_FIELDS.some((f) => caps[f] !== null);

export interface ServiceAccount {
  id: string;
  name: string;
  description: string | null;
  scopes: string[];
  enabled: boolean;
  key_count: number;
}

/** Scopes a key may be given: all of them, or only its service account's. */
export const allowedScopes = (account: Pick<ServiceAccount, "scopes"> | null): Scope[] =>
  !account || account.scopes.includes("*")
    ? [...SCOPES]
    : SCOPES.filter((s) => account.scopes.includes(s));

/** Who a key acts for: its service account's name, or the member who created it. */
export function ownerOf(key: ApiKey, accounts: readonly ServiceAccount[]): string | null {
  if (key.service_account_id) {
    return accounts.find((a) => a.id === key.service_account_id)?.name ?? null;
  }
  return key.created_by?.email ?? null;
}

export async function detail(res: Response): Promise<string> {
  const body = await res.json().catch(() => ({}));
  return body.detail ?? body.message ?? res.statusText;
}

export function CopyButton({ value, label }: { value: string; label?: string }) {
  const t = useTranslations("developersPage");
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      {done ? t("copied") : (label ?? t("copy"))}
    </Button>
  );
}

/** Full access, or a chosen set of scopes from `allowed`. */
export function ScopePicker({
  full,
  onFullChange,
  scopes,
  onScopesChange,
  allowed = SCOPES,
  fullLabel,
}: {
  full: boolean;
  onFullChange: (full: boolean) => void;
  scopes: ReadonlySet<string>;
  onScopesChange: (scopes: Set<string>) => void;
  allowed?: readonly Scope[];
  fullLabel?: string;
}) {
  const t = useTranslations("developersPage");
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1.5 text-sm font-medium">{t("access")}</legend>
      <div className="flex gap-1 rounded-md bg-surface-2 p-1" role="radiogroup">
        {[true, false].map((value) => (
          // biome-ignore lint/a11y/useSemanticElements: segmented control styled as buttons
          <button
            key={String(value)}
            type="button"
            role="radio"
            aria-checked={full === value}
            onClick={() => onFullChange(value)}
            className={`flex-1 rounded px-3 py-1.5 text-sm transition-colors ${
              full === value
                ? "bg-surface font-medium text-fg shadow-panel ring-1 ring-border-strong"
                : "text-fg-muted hover:text-fg"
            }`}
          >
            {value ? (fullLabel ?? t("full")) : t("restricted")}
          </button>
        ))}
      </div>
      {full ? null : (
        <div className="flex flex-col gap-2.5 rounded-md border border-border p-3">
          {allowed.map((scope) => {
            const id = `scope-${scope}`;
            return (
              <div key={scope} className="flex items-center justify-between gap-3">
                <Label htmlFor={id} className="font-normal">
                  {t(`scopes.${scope}`)}
                </Label>
                <Switch
                  id={id}
                  checked={scopes.has(scope)}
                  onCheckedChange={(on) => {
                    const next = new Set(scopes);
                    if (on) next.add(scope);
                    else next.delete(scope);
                    onScopesChange(next);
                  }}
                />
              </div>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}

/** "30 requests/min · 10,000 characters/month" */
export function CapsSummary({ caps }: { caps: KeyCaps }) {
  const t = useTranslations("developersPage.caps");
  const format = useFormatter();
  const parts = CAP_FIELDS.filter((f) => caps[f] !== null).map((f) =>
    t(`short.${f}`, { value: format.number(caps[f] ?? 0) }),
  );
  if (!parts.length) return null;
  return (
    <span className="flex flex-wrap gap-x-1.5">
      {parts.map((p, i) => (
        <span key={p} className="whitespace-nowrap">
          {i > 0 ? "· " : ""}
          {p}
        </span>
      ))}
    </span>
  );
}

/** Optional per-key caps: blank fields mean no cap. */
export function CapFields({
  draft,
  onChange,
}: {
  draft: CapDraft;
  onChange: (draft: CapDraft) => void;
}) {
  const t = useTranslations("developersPage.caps");
  return (
    <div className="flex flex-col gap-3">
      {CAP_FIELDS.map((f) => {
        const id = `cap-${f}`;
        const invalid = parseCap(draft[f]) === undefined;
        return (
          <div key={f} className="grid grid-cols-[1fr_9rem] items-center gap-3">
            <Label htmlFor={id} className="font-normal">
              {t(`labels.${f}`)}
            </Label>
            <Input
              id={id}
              inputMode="numeric"
              value={draft[f]}
              placeholder={t("none")}
              aria-invalid={invalid || undefined}
              onChange={(e) => onChange({ ...draft, [f]: e.target.value })}
            />
          </div>
        );
      })}
      <FieldHint>{t("hint")}</FieldHint>
    </div>
  );
}
