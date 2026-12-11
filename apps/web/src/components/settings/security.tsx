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
  FieldHint,
  Input,
  Label,
} from "@swar/ui";
import { KeyRoundIcon, LogOutIcon, ShieldCheckIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type FormEvent, useCallback, useEffect, useId, useMemo, useState } from "react";
import { renderSVG } from "uqr";
import { authPost } from "@/lib/auth-api";
import { deviceName } from "@/lib/device-name";
import { Passkeys } from "./passkeys";

interface Session {
  id: string;
  token: string;
  createdAt: string;
  updatedAt: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/** Steps of the password-protected actions. */
type Step =
  | { kind: "password"; action: "enable" | "disable" | "codes" }
  | { kind: "scan"; uri: string; codes: string[] }
  | { kind: "codes"; codes: string[] };

/** Two-step sign-in and the list of places you are signed in. Hidden unless signed in. */
export function Security() {
  const t = useTranslations("security");
  const format = useFormatter();
  const ids = { password: useId(), code: useId() };
  const [signedIn, setSignedIn] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [current, setCurrent] = useState<string | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [step, setStep] = useState<Step | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/get-session");
      const body = res.ok ? await res.json() : null;
      if (!body?.user) return;
      setSignedIn(true);
      setEnabled(Boolean(body.user.twoFactorEnabled));
      setCurrent(body.session?.id ?? null);
      const list = await fetch("/api/auth/list-sessions");
      if (list.ok) setSessions(await list.json());
    } catch {
      // Local mode has no accounts: nothing to show.
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const qr = useMemo(
    () => (step?.kind === "scan" ? renderSVG(step.uri, { border: 2 }) : null),
    [step],
  );
  const secret = step?.kind === "scan" ? new URL(step.uri).searchParams.get("secret") : null;

  if (!signedIn) return null;

  const close = () => {
    setStep(null);
    setPassword("");
    setCode("");
    setError(null);
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submitPassword = (event: FormEvent) => {
    event.preventDefault();
    if (step?.kind !== "password") return;
    const { action } = step;
    void run(async () => {
      if (action === "enable") {
        const res = await authPost("two-factor/enable", { password });
        setStep({ kind: "scan", uri: res.totpURI, codes: res.backupCodes });
      } else if (action === "disable") {
        await authPost("two-factor/disable", { password });
        close();
        await load();
      } else {
        const res = await authPost("two-factor/generate-backup-codes", { password });
        setStep({ kind: "codes", codes: res.backupCodes });
      }
      setPassword("");
    });
  };

  const confirmCode = (event: FormEvent) => {
    event.preventDefault();
    if (step?.kind !== "scan") return;
    const { codes } = step;
    void run(async () => {
      await authPost("two-factor/verify-totp", { code: code.trim() });
      setCode("");
      setStep({ kind: "codes", codes });
      await load();
    });
  };

  const revoke = (token: string) =>
    run(async () => {
      await authPost("revoke-session", { token });
      await load();
    });

  const revokeOthers = () =>
    run(async () => {
      await authPost("revoke-other-sessions");
      await load();
    });

  const saveCodes = (codes: string[]) => {
    const url = URL.createObjectURL(new Blob([`${codes.join("\n")}\n`], { type: "text/plain" }));
    Object.assign(document.createElement("a"), {
      href: url,
      download: "swar-backup-codes.txt",
    }).click();
    URL.revokeObjectURL(url);
  };

  const others = sessions.filter((s) => s.id !== current);

  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="text-base font-semibold">{t("title")}</h2>
        <p className="text-sm text-fg-muted">{t("hint")}</p>
      </div>
      <div className="flex flex-col gap-5 rounded-lg border border-border p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="flex items-center gap-2 text-sm font-medium">
              {t("twoFactor")}
              <Badge tone={enabled ? "success" : "outline"}>{enabled ? t("on") : t("off")}</Badge>
            </p>
            <p className="text-sm text-fg-muted">{t("twoFactorHint")}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {enabled ? (
              <>
                <Button
                  variant="outline"
                  onClick={() => setStep({ kind: "password", action: "codes" })}
                >
                  <KeyRoundIcon aria-hidden />
                  {t("newCodes")}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setStep({ kind: "password", action: "disable" })}
                >
                  {t("turnOff")}
                </Button>
              </>
            ) : (
              <Button onClick={() => setStep({ kind: "password", action: "enable" })}>
                <ShieldCheckIcon aria-hidden />
                {t("turnOn")}
              </Button>
            )}
          </div>
        </div>

        <Passkeys />

        <div className="flex flex-col gap-3 border-t border-border pt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium">{t("sessions")}</p>
              <p className="text-sm text-fg-muted">{t("sessionsHint")}</p>
            </div>
            <Button variant="outline" onClick={revokeOthers} disabled={busy || others.length === 0}>
              <LogOutIcon aria-hidden />
              {t("signOutOthers")}
            </Button>
          </div>
          <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
            {sessions.map((s) => (
              <li
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-3 px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-sm">
                    <span className="truncate">
                      {deviceName(s.userAgent) || t("unknownDevice")}
                    </span>
                    {s.id === current ? <Badge tone="accent">{t("thisDevice")}</Badge> : null}
                  </p>
                  <p className="text-xs text-fg-muted">
                    {t("sessionDetail", {
                      ip: s.ipAddress || "—",
                      seen: format.relativeTime(new Date(s.updatedAt)),
                    })}
                  </p>
                </div>
                {s.id === current ? null : (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => revoke(s.token)}
                    disabled={busy}
                    aria-label={t("signOutSession", { device: deviceName(s.userAgent) })}
                  >
                    {t("signOut")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
        {error && !step ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </div>

      <Dialog open={step !== null} onOpenChange={(open) => (open ? null : close())}>
        <DialogContent>
          {step?.kind === "password" ? (
            <form onSubmit={submitPassword} className="flex flex-col gap-5">
              <DialogTitle>{t(`${step.action}Title`)}</DialogTitle>
              <DialogDescription>{t(`${step.action}Body`)}</DialogDescription>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={ids.password}>{t("password")}</Label>
                <Input
                  id={ids.password}
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoFocus
                  required
                />
              </div>
              {error ? (
                <p role="alert" className="text-sm text-danger">
                  {error}
                </p>
              ) : null}
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="outline">
                    {t("cancel")}
                  </Button>
                </DialogClose>
                <Button type="submit" loading={busy} disabled={!password}>
                  {t("continue")}
                </Button>
              </DialogFooter>
            </form>
          ) : step?.kind === "scan" ? (
            <form onSubmit={confirmCode} className="flex flex-col gap-5">
              <DialogTitle>{t("scanTitle")}</DialogTitle>
              <DialogDescription>{t("scanBody")}</DialogDescription>
              {qr ? (
                <div
                  role="img"
                  aria-label={t("qrLabel")}
                  className="mx-auto size-44 rounded-md bg-white p-1 [&_svg]:size-full"
                  // biome-ignore lint/security/noDangerouslySetInnerHtml: SVG generated locally from the setup URI.
                  dangerouslySetInnerHTML={{ __html: qr }}
                />
              ) : null}
              {secret ? (
                <p className="text-center text-xs text-fg-muted">
                  {t("manualKey")}{" "}
                  <code className="select-all break-all font-mono text-fg">{secret}</code>
                </p>
              ) : null}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={ids.code}>{t("code")}</Label>
                <Input
                  id={ids.code}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9 ]{6,7}"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  autoFocus
                  required
                />
              </div>
              {error ? (
                <p role="alert" className="text-sm text-danger">
                  {error}
                </p>
              ) : null}
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="outline">
                    {t("cancel")}
                  </Button>
                </DialogClose>
                <Button type="submit" loading={busy}>
                  {t("verify")}
                </Button>
              </DialogFooter>
            </form>
          ) : step?.kind === "codes" ? (
            <div className="flex flex-col gap-5">
              <DialogTitle>{t("codesTitle")}</DialogTitle>
              <DialogDescription>{t("codesBody")}</DialogDescription>
              <ul className="grid grid-cols-2 gap-2 rounded-md bg-surface-2 p-3 font-mono text-sm">
                {step.codes.map((c) => (
                  <li key={c} className="select-all">
                    {c}
                  </li>
                ))}
              </ul>
              <FieldHint>{t("codesHint")}</FieldHint>
              <DialogFooter>
                <Button variant="outline" onClick={() => saveCodes(step.codes)}>
                  {t("downloadCodes")}
                </Button>
                <Button onClick={close}>{t("done")}</Button>
              </DialogFooter>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}
