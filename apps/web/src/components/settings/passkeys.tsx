// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import { browserSupportsWebAuthn, startRegistration } from "@simplewebauthn/browser";
import { Badge, Button } from "@swar/ui";
import { FingerprintIcon, Trash2Icon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { authGet, authPost, cancelled } from "@/lib/auth-api";
import { deviceName } from "@/lib/device-name";

interface Passkey {
  id: string;
  name?: string | null;
  createdAt: string;
  backedUp: boolean;
  deviceType: string;
}

/** Passkeys for signing in without a password. Rendered inside the Security section. */
export function Passkeys() {
  const t = useTranslations("security");
  const format = useFormatter();
  const [passkeys, setPasskeys] = useState<Passkey[]>([]);
  const [supported, setSupported] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setPasskeys(await authGet("passkey/list-user-passkeys"));
    } catch {
      setPasskeys([]);
    }
  }, []);

  useEffect(() => {
    setSupported(browserSupportsWebAuthn());
    void load();
  }, [load]);

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      const optionsJSON = await authGet("passkey/generate-register-options");
      const response = await startRegistration({ optionsJSON });
      await authPost("passkey/verify-registration", {
        response,
        name: deviceName(navigator.userAgent) || t("passkey"),
      });
      await load();
    } catch (e) {
      if (!cancelled(e)) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await authPost("passkey/delete-passkey", { id });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">{t("passkeys")}</p>
          <p className="text-sm text-fg-muted">
            {supported ? t("passkeysHint") : t("passkeysUnsupported")}
          </p>
        </div>
        <Button variant="outline" onClick={add} disabled={busy || !supported}>
          <FingerprintIcon aria-hidden />
          {t("addPasskey")}
        </Button>
      </div>
      {passkeys.length > 0 ? (
        <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
          {passkeys.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-sm">
                  <span className="truncate">{p.name || t("passkey")}</span>
                  {p.backedUp ? <Badge tone="neutral">{t("synced")}</Badge> : null}
                </p>
                <p className="text-xs text-fg-muted">
                  {t("passkeyAdded", {
                    date: format.dateTime(new Date(p.createdAt), { dateStyle: "medium" }),
                  })}
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => remove(p.id)}
                disabled={busy}
                aria-label={t("removePasskey", { name: p.name || t("passkey") })}
              >
                <Trash2Icon aria-hidden />
                {t("remove")}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
