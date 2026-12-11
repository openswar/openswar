// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import { browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";
import { Button, Card, CardContent, FieldHint, Input, Label, Switch } from "@swar/ui";
import { BuildingIcon, FingerprintIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useId, useState } from "react";
import { authGet, authPost, cancelled } from "@/lib/auth-api";
import { isWebUrl, safeNext } from "@/lib/redirects";

type Mode = "sign-in" | "sign-up" | "code";

export function AuthForm() {
  const t = useTranslations("auth");
  const router = useRouter();
  const ids = {
    name: useId(),
    email: useId(),
    password: useId(),
    hint: useId(),
    code: useId(),
    trust: useId(),
  };
  const [mode, setMode] = useState<Mode>("sign-in");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [backup, setBackup] = useState(false);
  const [trust, setTrust] = useState(false);
  const [webauthn, setWebauthn] = useState(false);

  useEffect(() => {
    setWebauthn(browserSupportsWebAuthn());
    // The identity provider sent the browser back here after a failed SSO sign-in.
    if (new URLSearchParams(window.location.search).get("error")) setError(t("ssoFailed"));
  }, [t]);

  const done = () => {
    router.replace(safeNext(new URLSearchParams(window.location.search).get("next")));
    router.refresh();
  };

  async function signInWithPasskey() {
    setBusy(true);
    setError(null);
    try {
      const optionsJSON = await authGet("passkey/generate-authenticate-options");
      const response = await startAuthentication({ optionsJSON });
      await authPost("passkey/verify-authentication", { response });
      done();
    } catch (e) {
      if (!cancelled(e)) setError(t("failed", { detail: (e as Error).message }));
      setBusy(false);
    }
  }

  async function signInWithSso() {
    const email = (document.getElementById(ids.email) as HTMLInputElement | null)?.value.trim();
    if (!email) {
      setError(t("ssoNeedsEmail"));
      document.getElementById(ids.email)?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { url } = await authPost("sign-in/sso", {
        email,
        loginHint: email,
        callbackURL: `${window.location.origin}/`,
        errorCallbackURL: `${window.location.origin}/sign-in?error=sso`,
      });
      // The URL comes from a provider a workspace admin configured: follow web URLs only.
      if (!isWebUrl(url))
        throw new Error("The identity provider's sign-in address is not a web URL.");
      window.location.assign(url);
    } catch (e) {
      setError(t("failed", { detail: (e as Error).message }));
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const fields = Object.fromEntries(form);
      const body =
        mode === "code"
          ? await authPost(`two-factor/${backup ? "verify-backup-code" : "verify-totp"}`, {
              code: String(fields.code).trim(),
              trustDevice: trust,
            })
          : await authPost(`${mode}/email`, fields);
      if (body.twoFactorRedirect) {
        // The password was right; the account asks for a second step.
        setMode("code");
        setBusy(false);
        return;
      }
      done();
    } catch (e) {
      setError(t("failed", { detail: (e as Error).message }));
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardContent className="flex flex-col gap-5">
        <h1 className="text-lg font-semibold tracking-tight">
          {mode === "code"
            ? t("codeTitle")
            : mode === "sign-in"
              ? t("signInTitle")
              : t("signUpTitle")}
        </h1>
        {mode === "code" ? (
          <form onSubmit={submit} className="flex flex-col gap-4">
            <p className="text-sm text-fg-muted">{backup ? t("backupHint") : t("codeHint")}</p>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.code}>{backup ? t("backupCode") : t("code")}</Label>
              <Input
                key={backup ? "backup" : "totp"}
                id={ids.code}
                name="code"
                inputMode={backup ? "text" : "numeric"}
                autoComplete="one-time-code"
                autoFocus
                required
              />
            </div>
            <div className="flex items-center gap-2">
              <Switch id={ids.trust} checked={trust} onCheckedChange={setTrust} />
              <Label htmlFor={ids.trust} className="font-normal">
                {t("trustDevice")}
              </Label>
            </div>
            {error ? (
              <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm">
                {error}
              </p>
            ) : null}
            <Button type="submit" loading={busy}>
              {t("verify")}
            </Button>
            <button
              type="button"
              className="text-sm font-medium text-fg-muted underline-offset-4 hover:text-fg hover:underline"
              onClick={() => {
                setBackup(!backup);
                setError(null);
              }}
            >
              {backup ? t("useApp") : t("useBackup")}
            </button>
          </form>
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-4">
            {mode === "sign-up" ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={ids.name}>{t("name")}</Label>
                <Input id={ids.name} name="name" autoComplete="name" required />
              </div>
            ) : null}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.email}>{t("email")}</Label>
              <Input id={ids.email} name="email" type="email" autoComplete="email" required />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.password}>{t("password")}</Label>
              <Input
                id={ids.password}
                name="password"
                type="password"
                minLength={10}
                autoComplete={mode === "sign-in" ? "current-password" : "new-password"}
                aria-describedby={mode === "sign-up" ? ids.hint : undefined}
                required
              />
              {mode === "sign-up" ? <FieldHint id={ids.hint}>{t("passwordHint")}</FieldHint> : null}
            </div>
            {error ? (
              <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm">
                {error}
              </p>
            ) : null}
            <Button type="submit" loading={busy}>
              {mode === "sign-in" ? t("signIn") : t("signUp")}
            </Button>
            {mode === "sign-in" && webauthn ? (
              <Button type="button" variant="outline" onClick={signInWithPasskey} disabled={busy}>
                <FingerprintIcon aria-hidden />
                {t("passkey")}
              </Button>
            ) : null}
            {mode === "sign-in" ? (
              <Button type="button" variant="outline" onClick={signInWithSso} disabled={busy}>
                <BuildingIcon aria-hidden />
                {t("sso")}
              </Button>
            ) : null}
          </form>
        )}
        {mode === "code" ? null : (
          <p className="text-center text-sm text-fg-muted">
            {mode === "sign-in" ? t("noAccount") : t("haveAccount")}{" "}
            <button
              type="button"
              className="font-medium text-fg underline-offset-4 hover:underline"
              onClick={() => {
                setMode(mode === "sign-in" ? "sign-up" : "sign-in");
                setError(null);
              }}
            >
              {mode === "sign-in" ? t("switchToSignUp") : t("switchToSignIn")}
            </button>
          </p>
        )}
      </CardContent>
    </Card>
  );
}
