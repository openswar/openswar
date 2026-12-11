// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import { Button } from "@swar/ui";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { detail } from "@/components/developers/shared";

const post = (path: string, body: object) =>
  fetch(`/api/auth/organization/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export function AcceptInvite({ id }: { id: string }) {
  const t = useTranslations("invite");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function accept() {
    setBusy(true);
    setError(null);
    const res = await post("accept-invitation", { invitationId: id });
    if (!res.ok) {
      setBusy(false);
      return setError(await detail(res));
    }
    const body = (await res.json()) as { member?: { organizationId?: string } };
    const organizationId = body.member?.organizationId;
    if (organizationId) await post("set-active", { organizationId });
    router.replace("/");
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-3">
      <Button onClick={accept} disabled={busy}>
        {t("join")}
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
