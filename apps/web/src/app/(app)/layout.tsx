// SPDX-License-Identifier: AGPL-3.0-or-later
import { AppShell, SkipLink } from "@swar/ui";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { AppSidebar } from "@/components/app-sidebar";
import { MobileNav } from "@/components/mobile-nav";
import { getSession } from "@/lib/session";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await getSession();
  if (session.kind === "signed-out") redirect("/sign-in");
  const t = await getTranslations("common");
  return (
    <>
      <SkipLink>{t("skipToContent")}</SkipLink>
      <AppShell sidebar={<AppSidebar signedIn={session.kind === "signed-in"} />}>
        <MobileNav />
        {children}
      </AppShell>
    </>
  );
}
