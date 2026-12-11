// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from "@swar/ui";
import { DownloadIcon, ScrollTextIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useState } from "react";

export interface AuditEvent {
  id: string;
  created_at: string;
  action: string;
  actor: { type: string; id: string | null; label: string | null };
  target: { type: string; id: string } | null;
  metadata: Record<string, unknown>;
  ip: string | null;
}

type Status = "loading" | "ready" | "local" | "forbidden" | "error";

/** Filter groups: the action prefix each one matches. */
export const GROUPS = [
  "all",
  "auth",
  "api_key",
  "member",
  "history",
  "pronunciation_dictionary",
  "webhook",
];
const PAGE = 50;
const KNOWN_ACTORS = new Set(["api_key", "operator", "system", "anonymous"]);

/** Events of a filter group (invitations belong with members, tokens with API keys). */
export function inGroup(action: string, group: string): boolean {
  if (group === "all") return true;
  const prefix = action.split(".")[0] ?? "";
  if (group === "member") return prefix === "member" || prefix === "invitation";
  if (group === "auth") return prefix === "auth" || prefix === "sso";
  if (group === "api_key") {
    return prefix === "api_key" || prefix === "single_use_token" || prefix === "service_account";
  }
  return prefix === group;
}

/** The most useful metadata of an event, as short text ("CI · audio", "ravi@… → admin"). */
export function summarize(e: AuditEvent): string {
  const m = e.metadata;
  const str = (k: string) => (typeof m[k] === "string" ? (m[k] as string) : null);
  if (e.action === "member.role_updated") {
    return `${str("email") ?? ""} ${str("previous_role") ?? "?"} → ${str("role") ?? "?"}`.trim();
  }
  const parts = [
    str("name"),
    str("email"),
    str("domain"),
    str("url"),
    Array.isArray(m.scopes) ? (m.scopes as string[]).join(", ") : null,
    str("type"),
    str("role"),
    str("format")?.toUpperCase() ?? null,
  ].filter((x): x is string => Boolean(x));
  return parts.join(" · ");
}

export function AuditLog() {
  const t = useTranslations("auditLog");
  const format = useFormatter();
  const filterId = useId();
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [group, setGroup] = useState("all");
  const [more, setMore] = useState(false);

  const load = useCallback(async (after: string | null) => {
    const q = new URLSearchParams({ limit: String(PAGE) });
    if (after) q.set("cursor", after);
    try {
      const res = await fetch(`/v1/audit-log?${q}`);
      if (res.status === 409 || res.status === 404) return setStatus("local");
      if (res.status === 403) return setStatus("forbidden");
      if (!res.ok) return setStatus("error");
      const body = (await res.json()) as { data: AuditEvent[]; next_cursor: string | null };
      setEvents((prev) => (after ? [...prev, ...body.data] : body.data));
      setCursor(body.next_cursor);
      setStatus("ready");
    } catch {
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    void load(null);
  }, [load]);

  // Message keys cannot contain dots, so "auth.sign_in" is stored as "auth_sign_in".
  const actionLabel = (action: string) => {
    const key = `actions.${action.replaceAll(".", "_")}` as Parameters<typeof t>[0];
    return t.has(key) ? t(key) : action;
  };
  const actorLabel = (e: AuditEvent) =>
    e.actor.label ??
    (KNOWN_ACTORS.has(e.actor.type) ? t(`actors.${e.actor.type as "api_key"}`) : e.actor.type);

  const shown = events.filter((e) => inGroup(e.action, group));

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{t("title")}</h2>
          <p className="text-sm text-fg-muted">{t("hint")}</p>
        </div>
        {status === "ready" ? (
          <div className="flex items-end gap-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor={filterId} className="text-xs">
                {t("filter")}
              </Label>
              <Select value={group} onValueChange={setGroup}>
                <SelectTrigger id={filterId} className="w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {GROUPS.map((g) => (
                    <SelectItem key={g} value={g}>
                      {t(`filters.${g as "all"}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline">
                  <DownloadIcon aria-hidden />
                  {t("export")}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem asChild>
                  <a href="/v1/audit-log/export?format=jsonl" download>
                    {t("exportJsonl")}
                  </a>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <a href="/v1/audit-log/export?format=csv" download>
                    {t("exportCsv")}
                  </a>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : null}
      </div>

      {status === "loading" ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : status !== "ready" ? (
        <p
          role={status === "error" ? "alert" : undefined}
          className="rounded-md border border-border bg-surface-2 px-4 py-3 text-sm"
        >
          {t(status === "local" ? "local" : status === "forbidden" ? "forbidden" : "loadError")}
        </p>
      ) : shown.length === 0 ? (
        <EmptyState
          icon={ScrollTextIcon}
          title={t("empty")}
          className="rounded-lg border border-border py-10"
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-surface">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs text-fg-muted">
              <tr>
                <th className="px-3 py-2 font-medium">{t("columns.time")}</th>
                <th className="px-3 py-2 font-medium">{t("columns.action")}</th>
                <th className="px-3 py-2 font-medium">{t("columns.actor")}</th>
                <th className="px-3 py-2 font-medium">{t("columns.target")}</th>
                <th className="px-3 py-2 font-medium">{t("columns.ip")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {shown.map((e) => (
                <tr key={e.id} className="align-top">
                  <td className="whitespace-nowrap px-3 py-2 text-fg-muted">
                    <time
                      dateTime={e.created_at}
                      title={format.dateTime(new Date(e.created_at), {
                        dateStyle: "medium",
                        timeStyle: "medium",
                      })}
                    >
                      {format.dateTime(new Date(e.created_at), {
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                    </time>
                  </td>
                  <td
                    className={cn(
                      "px-3 py-2",
                      e.action === "auth.sign_in_failed" && "font-medium text-danger",
                    )}
                  >
                    {actionLabel(e.action)}
                  </td>
                  <td className="max-w-56 truncate px-3 py-2" title={e.actor.id ?? undefined}>
                    {actorLabel(e)}
                  </td>
                  <td className="max-w-72 truncate px-3 py-2 text-fg-muted" title={summarize(e)}>
                    {summarize(e)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-xs text-fg-muted">
                    {e.ip ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {status === "ready" && cursor ? (
        <div className="flex justify-center">
          <Button
            variant="outline"
            loading={more}
            onClick={async () => {
              setMore(true);
              await load(cursor);
              setMore(false);
            }}
          >
            {t("loadMore")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
