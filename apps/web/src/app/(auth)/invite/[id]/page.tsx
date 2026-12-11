// SPDX-License-Identifier: AGPL-3.0-or-later
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Brand } from "@/components/brand";
import { AcceptInvite } from "@/components/workspace/accept-invite";
import { getSession } from "@/lib/session";

export async function generateMetadata() {
  const t = await getTranslations("invite");
  return { title: t("title") };
}

export default async function InvitePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSession();
  if (session.kind !== "signed-in") {
    redirect(`/sign-in?next=${encodeURIComponent(`/invite/${id}`)}`);
  }
  const t = await getTranslations();
  return (
    <main className="flex min-h-dvh items-center justify-center bg-bg px-4">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex flex-col items-center gap-2 text-center">
          <Brand name={t("common.appName")} />
          <p className="text-sm text-fg-muted">{t("invite.hint")}</p>
        </div>
        <AcceptInvite id={id} />
      </div>
    </main>
  );
}
