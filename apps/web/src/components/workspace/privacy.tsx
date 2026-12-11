// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@swar/ui";
import { DownloadIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState } from "react";
import { detail } from "@/components/developers/shared";
import { fromRetention, RETENTION, type Retention, toRetention } from "@/lib/retention";

type Status = "loading" | "ready" | "hidden";

export function Privacy() {
  const t = useTranslations("privacy");
  const retentionId = useId();
  const confirmId = useId();
  const [status, setStatus] = useState<Status>("loading");
  const [slug, setSlug] = useState("");
  const [retention, setRetention] = useState<Retention>("keep");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const [p, w] = await Promise.all([fetch("/v1/workspace/privacy"), fetch("/v1/workspace")]);
        if (!p.ok || !w.ok) return setStatus("hidden"); // local mode, or not an owner/admin
        setRetention(toRetention((await p.json()).history_retention_days));
        setSlug((await w.json()).slug);
        setStatus("ready");
      } catch {
        setStatus("hidden");
      }
    })();
  }, []);

  if (status !== "ready") return null;

  const change = async (value: string) => {
    setError(null);
    setSaved(false);
    const res = await fetch("/v1/workspace/privacy", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ history_retention_days: fromRetention(value) }),
    });
    if (!res.ok) return setError(await detail(res));
    setRetention(value as Retention);
    setSaved(true);
  };

  const download = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/v1/workspace/export");
      if (!res.ok) return setError(await detail(res));
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1];
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement("a"), {
        href: url,
        download: name ?? "workspace.json",
      });
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    const res = await fetch("/v1/workspace", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: typed }),
    });
    setBusy(false);
    if (!res.ok) return setError(await detail(res));
    window.location.assign("/");
  };

  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="text-base font-semibold">{t("title")}</h2>
        <p className="text-sm text-fg-muted">{t("hint")}</p>
      </div>
      <div className="flex flex-col gap-5 rounded-lg border border-border p-4">
        <div className="grid items-center gap-3 sm:grid-cols-[1fr_14rem]">
          <div>
            <Label htmlFor={retentionId}>{t("retention")}</Label>
            <p className="text-sm text-fg-muted">{t("retentionHint")}</p>
          </div>
          <Select value={retention} onValueChange={change}>
            <SelectTrigger id={retentionId}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RETENTION.map((r) => (
                <SelectItem key={r} value={r}>
                  {t(`retentions.${r}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {retention === "0" ? <p className="text-sm text-fg-muted">{t("zeroNote")}</p> : null}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <div>
            <p className="text-sm font-medium">{t("export")}</p>
            <p className="text-sm text-fg-muted">{t("exportHint")}</p>
          </div>
          <Button variant="outline" onClick={download} disabled={busy}>
            <DownloadIcon aria-hidden />
            {t("download")}
          </Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <div>
            <p className="text-sm font-medium">{t("delete")}</p>
            <p className="text-sm text-fg-muted">{t("deleteHint")}</p>
          </div>
          <Button variant="outline" onClick={() => setConfirming(true)}>
            <Trash2Icon aria-hidden />
            {t("deleteAction")}
          </Button>
        </div>
        {saved ? <p className="text-sm text-fg-muted">{t("saved")}</p> : null}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </div>

      <Dialog
        open={confirming}
        onOpenChange={(open) => {
          setConfirming(open);
          if (!open) setTyped("");
        }}
      >
        <DialogContent>
          <div className="flex flex-col gap-5">
            <DialogTitle>{t("deleteTitle")}</DialogTitle>
            <DialogDescription>{t("deleteBody")}</DialogDescription>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={confirmId}>{t("typeSlug", { slug })}</Label>
              <Input
                id={confirmId}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
                autoFocus
              />
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline">{t("cancel")}</Button>
              </DialogClose>
              <Button onClick={remove} disabled={busy || typed !== slug}>
                {t("deleteConfirm")}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
