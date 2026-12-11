// SPDX-License-Identifier: AGPL-3.0-or-later
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AuthForm } from "@/components/auth-form";
import { Brand } from "@/components/brand";
import { getSession } from "@/lib/session";

export async function generateMetadata() {
  const t = await getTranslations("auth");
  return { title: t("signIn") };
}

export default async function SignInPage() {
  const session = await getSession();
  if (session.kind === "signed-in" || session.kind === "local") redirect("/");
  const t = await getTranslations();
  return (
    <main className="flex min-h-dvh items-center justify-center bg-bg px-4">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex flex-col items-center gap-2 text-center">
          <Brand name={t("common.appName")} />
          <p className="text-sm text-fg-muted">{t("auth.tagline")}</p>
        </div>
        <AuthForm />
      </div>
    </main>
  );
}
