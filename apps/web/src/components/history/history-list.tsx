// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
  EmptyState,
  Spinner,
} from "@swar/ui";
import {
  DownloadIcon,
  FileTextIcon,
  HistoryIcon,
  PauseIcon,
  PlayIcon,
  Trash2Icon,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  deleteHistoryItem,
  downloadUrl,
  fetchHistory,
  type HistoryItem,
  type HistoryPage,
  sourceName,
} from "@/lib/history";

const PAGE_SIZE = 25;

function DeleteButton({ onConfirm }: { onConfirm: () => Promise<void> }) {
  const t = useTranslations("historyPage");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={t("delete")}>
          <Trash2Icon aria-hidden />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{t("deleteTitle")}</DialogTitle>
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
              await onConfirm();
              setBusy(false);
              setOpen(false);
            }}
          >
            {t("delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function HistoryList() {
  const t = useTranslations("historyPage");
  const tPage = useTranslations("pages.history");
  const format = useFormatter();
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [status, setStatus] = useState<HistoryPage["status"] | "loading">("loading");
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);
  const player = useRef<HTMLAudioElement>(null);

  const load = useCallback(async (after: string | null) => {
    const page = await fetchHistory({ limit: PAGE_SIZE, cursor: after });
    if (page.status === "ok") {
      setItems((prev) => (after ? [...prev, ...page.data] : page.data));
      setCursor(page.nextCursor);
    }
    setStatus(page.status);
  }, []);

  useEffect(() => {
    void load(null);
  }, [load]);

  function toggle(item: HistoryItem) {
    const audio = player.current;
    if (!audio) return;
    if (playing === item.id) {
      audio.pause();
      return;
    }
    audio.src = item.audio_url;
    audio.play().catch(() => setPlaying(null));
    setPlaying(item.id);
  }

  if (status === "loading") {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }
  if (status !== "ok") {
    return (
      <p
        role={status === "error" ? "alert" : undefined}
        className="rounded-md border border-border bg-surface-2 px-4 py-3 text-sm"
      >
        {t(status === "local" ? "local" : status === "disabled" ? "disabled" : "loadError")}
      </p>
    );
  }
  if (items.length === 0) {
    return (
      <EmptyState
        icon={HistoryIcon}
        title={tPage("emptyTitle")}
        description={tPage("emptyBody")}
        className="rounded-lg border border-border py-16"
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* biome-ignore lint/a11y/useMediaCaption: each row shows the spoken text */}
      <audio
        ref={player}
        hidden
        onPause={() => setPlaying(null)}
        onEnded={() => setPlaying(null)}
      />
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
        {items.map((item) => (
          <li key={item.id} className="flex items-start gap-3 px-4 py-3">
            <Button
              variant="secondary"
              size="icon-sm"
              aria-label={playing === item.id ? t("pause") : t("play")}
              aria-pressed={playing === item.id}
              onClick={() => toggle(item)}
            >
              {playing === item.id ? <PauseIcon aria-hidden /> : <PlayIcon aria-hidden />}
            </Button>
            <div className="min-w-0 flex-1">
              {item.kind === "stt" && sourceName(item) ? (
                <p className="truncate text-sm font-medium">{sourceName(item)}</p>
              ) : null}
              <p className="line-clamp-2 text-sm">{item.text}</p>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
                <Badge>
                  {item.kind === "tts" || item.kind === "stt" ? t(`kinds.${item.kind}`) : item.kind}
                </Badge>
                <span>{item.voice_id ?? item.model}</span>
                <span aria-hidden>·</span>
                <span>{item.format.toUpperCase()}</span>
                <span aria-hidden>·</span>
                <span>{t("size", { size: item.size_bytes })}</span>
                <span aria-hidden>·</span>
                <time
                  dateTime={item.created_at}
                  title={format.dateTime(new Date(item.created_at), {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                >
                  {format.relativeTime(new Date(item.created_at))}
                </time>
              </p>
            </div>
            {item.kind === "stt" ? (
              <Button asChild variant="ghost" size="icon-sm">
                <a href={`/stt?item=${encodeURIComponent(item.id)}`} aria-label={t("openEditor")}>
                  <FileTextIcon aria-hidden />
                </a>
              </Button>
            ) : null}
            <Button asChild variant="ghost" size="icon-sm">
              <a href={downloadUrl(item)} aria-label={t("download")}>
                <DownloadIcon aria-hidden />
              </a>
            </Button>
            <DeleteButton
              onConfirm={async () => {
                if (await deleteHistoryItem(item.id)) {
                  if (playing === item.id) player.current?.pause();
                  setItems((prev) => prev.filter((i) => i.id !== item.id));
                }
              }}
            />
          </li>
        ))}
      </ul>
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
