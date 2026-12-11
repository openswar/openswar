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
} from "@swar/ui";
import { DownloadIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState } from "react";
import { detail } from "@/components/developers/shared";

/** Download your data, or erase your account. Hidden unless signed in with an account. */
export function AccountData() {
  const t = useTranslations("accountData");
  const confirmId = useId();
  const [signedIn, setSignedIn] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/auth/get-session");
        const body = res.ok ? await res.json() : null;
        if (body?.user?.email) {
          setEmail(body.user.email);
          setSignedIn(true);
        }
      } catch {
        // Local mode has no accounts: nothing to show.
      }
    })();
  }, []);

  if (!signedIn) return null;

  const download = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/v1/me/export");
      if (!res.ok) return setError(await detail(res));
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1];
      const url = URL.createObjectURL(await res.blob());
      Object.assign(document.createElement("a"), {
        href: url,
        download: name ?? "swar-account.json",
      }).click();
      URL.revokeObjectURL(url);
    } finally {
      setBusy(false);
    }
  };

  const erase = async () => {
    setBusy(true);
    setError(null);
    const res = await fetch("/v1/me", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: typed }),
    });
    setBusy(false);
    if (!res.ok) {
      setConfirming(false);
      return setError(await detail(res));
    }
    window.location.assign("/sign-in");
  };

  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="text-base font-semibold">{t("title")}</h2>
        <p className="text-sm text-fg-muted">{t("hint", { email })}</p>
      </div>
      <div className="flex flex-col gap-5 rounded-lg border border-border p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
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
              <Label htmlFor={confirmId}>{t("typeEmail", { email })}</Label>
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
              <Button
                onClick={erase}
                disabled={busy || typed.trim().toLowerCase() !== email.toLowerCase()}
              >
                {t("deleteConfirm")}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
