// SPDX-License-Identifier: AGPL-3.0-or-later
import { Page, PageHeader } from "@swar/ui";
import { getTranslations } from "next-intl/server";
import { featureMetadata } from "@/components/feature-page";
import { HistoryList } from "@/components/history/history-list";

export const generateMetadata = () => featureMetadata("history");

export default async function HistoryPage() {
  const t = await getTranslations("pages.history");
  return (
    <Page className="max-w-4xl">
      <PageHeader title={t("title")} description={t("description")} />
      <HistoryList />
    </Page>
  );
}
