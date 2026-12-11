// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from "@swar/ui";
import { ActivityIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import {
  dailySeries,
  fetchRequestLog,
  fetchUsage,
  type Metric,
  type RequestLogEntry,
  type Result,
  type UsageKind,
  type UsageSummary,
} from "@/lib/usage";

const RANGES = [7, 30, 90] as const;
const METRICS = ["requests", "characters", "audio_seconds"] as const;
const LOG_PAGE = 25;

/** Audio duration: seconds under a minute, minutes above. */
function useDuration() {
  const t = useTranslations("usagePage");
  return (seconds: number) =>
    seconds < 60 ? t("seconds", { value: seconds }) : t("minutes", { value: seconds / 60 });
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-1 p-4">
        <span className="text-xs text-fg-muted">{label}</span>
        <span className="text-2xl font-semibold tabular-nums tracking-tight">{value}</span>
        {hint ? <span className="text-xs text-fg-subtle">{hint}</span> : null}
      </CardContent>
    </Card>
  );
}

function Notice({ status }: { status: Exclude<Result<unknown>["status"], "ok"> }) {
  const t = useTranslations("usagePage");
  return (
    <p
      role={status === "error" ? "alert" : undefined}
      className="rounded-md border border-border bg-surface-2 px-4 py-3 text-sm"
    >
      {t(status === "error" ? "loadError" : status)}
    </p>
  );
}

function KindBadge({ kind }: { kind: UsageKind }) {
  const t = useTranslations("usagePage.kinds");
  const label = {
    tts: t("tts"),
    stt: t("stt"),
    tts_stream: t("tts_stream"),
    stt_stream: t("stt_stream"),
    isolation: t("isolation"),
  }[kind];
  return <Badge>{label}</Badge>;
}

function Chart({ summary, days, metric }: { summary: UsageSummary; days: number; metric: Metric }) {
  const t = useTranslations("usagePage");
  const format = useFormatter();
  const duration = useDuration();
  const points = dailySeries(summary, days, metric);
  const max = Math.max(...points.map((p) => p.value), 1);
  const show = (v: number) =>
    metric === "audio_seconds" ? duration(v) : format.number(v, { notation: "compact" });
  const total = points.reduce((sum, p) => sum + p.value, 0);
  return (
    <figure className="flex flex-col gap-2">
      <div
        role="img"
        aria-label={t("chartLabel", { metric: t(`metrics.${metric}`), total: show(total), days })}
        className="flex h-40 items-end gap-px border-b border-border"
      >
        {points.map((p) => {
          const label = `${format.dateTime(p.day, { dateStyle: "medium", timeZone: "UTC" })}: ${show(p.value)}${
            p.errors ? ` · ${t("errorsCount", { count: p.errors })}` : ""
          }`;
          return (
            <div
              key={p.day.getTime()}
              title={label}
              className="group flex h-full min-w-0 flex-1 flex-col justify-end"
            >
              <div
                className="flex w-full flex-col justify-end overflow-hidden rounded-t-sm bg-accent group-hover:opacity-80"
                style={{ height: `${(p.value / max) * 100}%`, minHeight: p.value ? 2 : 0 }}
              >
                {p.errors ? (
                  <div
                    className="w-full bg-danger"
                    style={{ height: `${(p.errors / p.value) * 100}%` }}
                  />
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      <figcaption className="flex justify-between text-xs text-fg-subtle">
        <span>
          {format.dateTime(points[0]?.day ?? new Date(), { dateStyle: "medium", timeZone: "UTC" })}
        </span>
        {metric === "requests" ? (
          <span className="flex items-center gap-3">
            <span className="flex items-center gap-1">
              <span aria-hidden className="size-2 rounded-sm bg-accent" /> {t("legendOk")}
            </span>
            <span className="flex items-center gap-1">
              <span aria-hidden className="size-2 rounded-sm bg-danger" /> {t("legendErrors")}
            </span>
          </span>
        ) : null}
        <span>
          {format.dateTime(points.at(-1)?.day ?? new Date(), {
            dateStyle: "medium",
            timeZone: "UTC",
          })}
        </span>
      </figcaption>
    </figure>
  );
}

function RequestLog() {
  const t = useTranslations("usagePage");
  const format = useFormatter();
  const [rows, setRows] = useState<RequestLogEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<Result<unknown>["status"] | "loading">("loading");
  const [loadingMore, setLoadingMore] = useState(false);

  const load = useCallback(async (after: string | null) => {
    const res = await fetchRequestLog({ limit: LOG_PAGE, cursor: after });
    if (res.status === "ok") {
      setRows((prev) => (after ? [...prev, ...res.value.data] : res.value.data));
      setCursor(res.value.next_cursor);
    }
    setStatus(res.status);
  }, []);

  useEffect(() => {
    void load(null);
  }, [load]);

  if (status === "loading") return <Spinner />;
  if (status !== "ok") return <Notice status={status} />;
  if (rows.length === 0) return <p className="text-sm text-fg-muted">{t("noRequests")}</p>;
  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-surface-2 text-left text-xs text-fg-muted">
            <tr>
              <th className="px-3 py-2 font-medium">{t("columns.time")}</th>
              <th className="px-3 py-2 font-medium">{t("columns.type")}</th>
              <th className="px-3 py-2 font-medium">{t("columns.model")}</th>
              <th className="px-3 py-2 font-medium">{t("columns.status")}</th>
              <th className="px-3 py-2 text-right font-medium">{t("columns.usage")}</th>
              <th className="px-3 py-2 text-right font-medium">{t("columns.latency")}</th>
              <th className="px-3 py-2 font-medium">{t("columns.source")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap px-3 py-2">
                  <time
                    dateTime={r.created_at}
                    title={`${format.dateTime(new Date(r.created_at), { dateStyle: "medium", timeStyle: "medium" })} · ${r.id}`}
                  >
                    {format.relativeTime(new Date(r.created_at))}
                  </time>
                </td>
                <td className="px-3 py-2">
                  <KindBadge kind={r.kind} />
                </td>
                <td className="px-3 py-2 font-mono text-xs">{r.engine_id ?? r.model}</td>
                <td className="px-3 py-2">
                  <Badge tone={r.status < 400 ? "success" : "danger"}>{r.status}</Badge>
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                  {r.kind === "stt" || r.kind === "stt_stream" || r.kind === "isolation"
                    ? t("seconds", { value: r.audio_seconds })
                    : t("characters", { count: r.characters })}
                </td>
                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                  {t("ms", { value: r.latency_ms })}
                </td>
                <td className="px-3 py-2 text-fg-muted">
                  {r.api_key_id ? t("sourceKey") : t("sourceUser")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {cursor ? (
        <div className="flex justify-center">
          <Button
            variant="outline"
            loading={loadingMore}
            onClick={async () => {
              setLoadingMore(true);
              await load(cursor);
              setLoadingMore(false);
            }}
          >
            {t("loadMore")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function Usage() {
  const t = useTranslations("usagePage");
  const format = useFormatter();
  const duration = useDuration();
  const [days, setDays] = useState<number>(30);
  const [metric, setMetric] = useState<Metric>("requests");
  const [result, setResult] = useState<Result<UsageSummary> | null>(null);

  useEffect(() => {
    let live = true;
    setResult(null);
    fetchUsage(days).then((r) => live && setResult(r));
    return () => {
      live = false;
    };
  }, [days]);

  return (
    <section aria-labelledby="usage-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="usage-heading" className="text-lg font-semibold tracking-tight">
            {t("title")}
          </h2>
          <p className="text-sm text-fg-muted">{t("hint")}</p>
        </div>
        <div className="flex gap-2">
          <Select value={metric} onValueChange={(v) => setMetric(v as Metric)}>
            <SelectTrigger className="w-40" aria-label={t("metric")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {METRICS.map((m) => (
                <SelectItem key={m} value={m}>
                  {t(`metrics.${m}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={String(days)} onValueChange={(v) => setDays(Number(v))}>
            <SelectTrigger className="w-36" aria-label={t("range")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RANGES.map((d) => (
                <SelectItem key={d} value={String(d)}>
                  {t("lastDays", { count: d })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      {result === null ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : result.status !== "ok" ? (
        <Notice status={result.status} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat
              label={t("metrics.requests")}
              value={format.number(result.value.totals.requests)}
            />
            <Stat
              label={t("errorRate")}
              value={format.number(
                result.value.totals.requests
                  ? result.value.totals.errors / result.value.totals.requests
                  : 0,
                { style: "percent", maximumFractionDigits: 1 },
              )}
              hint={t("errorsCount", { count: result.value.totals.errors })}
            />
            <Stat
              label={t("metrics.characters")}
              value={format.number(result.value.totals.characters, { notation: "compact" })}
            />
            <Stat
              label={t("metrics.audio_seconds")}
              value={duration(result.value.totals.audio_seconds)}
            />
          </div>
          {result.value.totals.requests === 0 ? (
            <EmptyState
              icon={ActivityIcon}
              title={t("emptyTitle")}
              description={t("emptyBody")}
              className="rounded-lg border border-border py-10"
            />
          ) : (
            <Chart summary={result.value} days={days} metric={metric} />
          )}
          <h3 className="mt-2 text-base font-semibold tracking-tight">{t("requests")}</h3>
          <RequestLog key={days} />
        </>
      )}
    </section>
  );
}
