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
import { CheckIcon, CopyIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useCallback, useEffect, useId, useState } from "react";
import { authGet, authPost } from "@/lib/auth-api";
import { dnsRecordName, providerSlug, redirectUri } from "@/lib/sso";

interface Provider {
  providerId: string;
  type: "oidc" | "saml";
  issuer: string;
  domain: string;
  organizationId: string | null;
  domainVerified: boolean;
  spMetadataUrl: string;
}

function Copyable({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded bg-surface-2 px-2 py-1 font-mono text-xs">
        {value}
      </code>
      <Button
        variant="ghost"
        size="icon"
        aria-label={label}
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      </Button>
    </div>
  );
}

/** Single sign-on providers of the current workspace. Shown to owners and admins. */
export function SingleSignOn() {
  const t = useTranslations("sso");
  const ids = { issuer: useId(), client: useId(), secret: useId(), domain: useId() };
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [adding, setAdding] = useState(false);
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (id: string) => {
    const body = (await authGet("sso/providers")) as { providers: Provider[] };
    setProviders(body.providers.filter((p) => p.organizationId === id));
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/v1/workspace");
        if (!res.ok) return; // local mode
        const w = (await res.json()) as { id: string; role: string };
        if (w.role !== "owner" && w.role !== "admin") return;
        await load(w.id);
        setWorkspaceId(w.id);
      } catch {
        // No accounts on this server, or the SSO plugin is unavailable: nothing to show.
      }
    })();
  }, [load]);

  if (!workspaceId) return null;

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

  const add = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (name: string) => String(data.get(name) ?? "").trim();
    const domain = field("domain").toLowerCase();
    void run(async () => {
      const created = await authPost("sso/register", {
        providerId: providerSlug(
          domain,
          providers.map((p) => p.providerId),
        ),
        issuer: field("issuer").replace(/\/+$/, ""),
        domain,
        organizationId: workspaceId,
        oidcConfig: {
          clientId: field("clientId"),
          clientSecret: String(data.get("clientSecret") ?? ""),
          pkce: true,
        },
      });
      if (created.domainVerificationToken) {
        setTokens((all) => ({ ...all, [created.providerId]: created.domainVerificationToken }));
      }
      setAdding(false);
      await load(workspaceId);
    });
  };

  const showRecord = (p: Provider) =>
    run(async () => {
      const res = await authPost("sso/request-domain-verification", { providerId: p.providerId });
      setTokens((all) => ({ ...all, [p.providerId]: res.domainVerificationToken }));
    });

  const verify = (p: Provider) =>
    run(async () => {
      await authPost("sso/verify-domain", { providerId: p.providerId });
      await load(workspaceId);
    });

  const remove = (p: Provider) =>
    run(async () => {
      await authPost("sso/delete-provider", { providerId: p.providerId });
      await load(workspaceId);
    });

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{t("title")}</h2>
          <p className="text-sm text-fg-muted">{t("hint")}</p>
        </div>
        <Button variant="outline" onClick={() => setAdding(true)}>
          <PlusIcon aria-hidden />
          {t("add")}
        </Button>
      </div>

      {providers.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-4 text-sm text-fg-muted">
          {t("empty")}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
          {providers.map((p) => (
            <li key={p.providerId} className="flex flex-col gap-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    {p.domain}
                    <Badge tone={p.domainVerified ? "success" : "outline"}>
                      {p.domainVerified ? t("verified") : t("unverified")}
                    </Badge>
                  </p>
                  <p className="truncate text-xs text-fg-muted">
                    {p.type.toUpperCase()} · {p.issuer}
                  </p>
                </div>
                <div className="flex gap-2">
                  {p.domainVerified ? null : (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => (tokens[p.providerId] ? verify(p) : showRecord(p))}
                      disabled={busy}
                    >
                      {tokens[p.providerId] ? t("verify") : t("setUpDomain")}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => remove(p)}
                    disabled={busy}
                    aria-label={t("remove", { domain: p.domain })}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <p className="text-xs text-fg-muted">{t("redirectUri")}</p>
                <Copyable value={redirectUri(p.spMetadataUrl, p.providerId)} label={t("copy")} />
              </div>
              {!p.domainVerified && tokens[p.providerId] ? (
                <div className="flex flex-col gap-1">
                  <p className="text-xs text-fg-muted">{t("dnsHint")}</p>
                  <Copyable value={dnsRecordName(p.providerId, p.domain)} label={t("copy")} />
                  <Copyable value={tokens[p.providerId] ?? ""} label={t("copy")} />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}

      <Dialog
        open={adding}
        onOpenChange={(open) => {
          setAdding(open);
          setError(null);
        }}
      >
        <DialogContent>
          <form onSubmit={add} className="flex flex-col gap-5">
            <DialogTitle>{t("addTitle")}</DialogTitle>
            <DialogDescription>{t("addBody")}</DialogDescription>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.domain}>{t("domain")}</Label>
              <Input id={ids.domain} name="domain" placeholder="example.com" required />
              <FieldHint>{t("domainHint")}</FieldHint>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.issuer}>{t("issuer")}</Label>
              <Input
                id={ids.issuer}
                name="issuer"
                type="url"
                placeholder="https://login.example.com"
                required
              />
              <FieldHint>{t("issuerHint")}</FieldHint>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.client}>{t("clientId")}</Label>
              <Input id={ids.client} name="clientId" autoComplete="off" required />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={ids.secret}>{t("clientSecret")}</Label>
              <Input
                id={ids.secret}
                name="clientSecret"
                type="password"
                autoComplete="off"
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
                {t("save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
