// SPDX-License-Identifier: AGPL-3.0-or-later
import { Sidebar } from "@swar/ui";
import { getTranslations } from "next-intl/server";
import { Brand } from "./brand";
import { NavList } from "./nav-list";
import { PreferencesMenu } from "./preferences-menu";

export async function AppSidebar({ signedIn }: { signedIn: boolean }) {
  const t = await getTranslations();
  return (
    <Sidebar aria-label={t("nav.label")}>
      <Brand name={t("common.appName")} />
      <NavList />
      <div className="mt-auto border-t border-border pt-3">
        <PreferencesMenu signedIn={signedIn} />
      </div>
    </Sidebar>
  );
}
