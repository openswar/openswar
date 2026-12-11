// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import { EmptyState, Spinner } from "@swar/ui";
import { AudioLinesIcon, CaptionsIcon, ClockIcon } from "lucide-react";
import Link from "next/link";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { fetchHistory, type HistoryItem, sourceName } from "@/lib/history";

const LIMIT = 5;

/** The newest few history items, linking to History for the rest. */
export function RecentWork() {
  const t = useTranslations();
  const format = useFormatter();
  const [items, setItems] = useState<HistoryItem[] | null>(null);

  useEffect(() => {
    let live = true;
    fetchHistory({ limit: LIMIT }).then((page) => {
      if (live) setItems(page.status === "ok" ? page.data : []);
    });
    return () => {
      live = false;
    };
  }, []);

  if (items === null) {
    return (
      <div className="flex h-24 items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <EmptyState
        icon={ClockIcon}
        title={t("pages.home.emptyTitle")}
        description={t("pages.home.emptyBody")}
      />
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
        {items.map((item) => {
          const Icon = item.kind === "stt" ? CaptionsIcon : AudioLinesIcon;
          const label = (item.kind === "stt" && sourceName(item)) || item.text;
          return (
            <li key={item.id} className="flex items-center gap-3 px-4 py-3">
              <Icon className="size-4 shrink-0 text-fg-muted" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
              <span className="shrink-0 text-xs text-fg-muted">
                {item.kind === "tts" || item.kind === "stt"
                  ? t(`historyPage.kinds.${item.kind}`)
                  : item.kind}
                {" · "}
                {format.relativeTime(new Date(item.created_at))}
              </span>
            </li>
          );
        })}
      </ul>
      <Link href="/history" className="self-end text-sm text-fg-muted hover:text-fg">
        {t("pages.home.viewAll")}
      </Link>
    </div>
  );
}
