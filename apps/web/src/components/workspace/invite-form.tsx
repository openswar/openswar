// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import {
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@swar/ui";
import { useTranslations } from "next-intl";
import { type FormEvent, useId, useState } from "react";
import { detail } from "@/components/developers/shared";

/**
 * Invites someone by email and shows the link to send them. OpenSwar sends no email: the
 * link carries the invitation's random ID, which is what lets its holder join.
 */
export function InviteForm({
  roles,
  roleName,
  onInvited,
}: {
  roles: string[];
  roleName: (name: string) => string;
  onInvited: () => void;
}) {
  const t = useTranslations("rolesPanel");
  const ids = { email: useId(), role: useId() };
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setLink(null);
    setCopied(false);
    const res = await fetch("/api/auth/organization/invite-member", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: email.trim(), role }),
    });
    setBusy(false);
    if (!res.ok) return setError(await detail(res));
    const { id } = (await res.json()) as { id: string };
    setLink(`${window.location.origin}/invite/${id}`);
    setEmail("");
    onInvited();
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <div>
        <h3 className="text-sm font-semibold">{t("invite")}</h3>
        <p className="text-sm text-fg-muted">{t("inviteHint")}</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex min-w-56 flex-1 flex-col gap-1.5">
          <Label htmlFor={ids.email}>{t("inviteEmail")}</Label>
          <Input
            id={ids.email}
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="off"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.role}>{t("role")}</Label>
          <Select value={role} onValueChange={setRole}>
            <SelectTrigger id={ids.role} className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {roles.map((r) => (
                <SelectItem key={r} value={r}>
                  {roleName(r)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button type="submit" disabled={busy || !email.trim()}>
          {t("inviteSend")}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {link ? (
        <div className="flex flex-col gap-1.5" aria-live="polite">
          <p className="text-sm">{t("inviteLink")}</p>
          <div className="flex gap-2">
            <Input readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
            <Button
              type="button"
              variant="outline"
              onClick={async () => {
                await navigator.clipboard.writeText(link);
                setCopied(true);
              }}
            >
              {copied ? t("copied") : t("copy")}
            </Button>
          </div>
        </div>
      ) : null}
    </form>
  );
}
