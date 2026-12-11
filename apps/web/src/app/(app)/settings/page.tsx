// SPDX-License-Identifier: AGPL-3.0-or-later
import { Page, PageHeader } from "@swar/ui";
import { getTranslations } from "next-intl/server";
import { featureMetadata } from "@/components/feature-page";
import { AccountData } from "@/components/settings/account-data";
import { Security } from "@/components/settings/security";

export const generateMetadata = () => featureMetadata("settings");

export default async function SettingsPage() {
  const t = await getTranslations("pages.settings");
  return (
    <Page className="flex max-w-5xl flex-col gap-10">
      <PageHeader title={t("title")} description={t("description")} />
      <Security />
      <AccountData />
    </Page>
  );
}
