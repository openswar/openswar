// SPDX-License-Identifier: AGPL-3.0-or-later
import { Page, PageHeader } from "@swar/ui";
import { getTranslations } from "next-intl/server";
import { featureMetadata } from "@/components/feature-page";
import { Reader } from "@/components/reader/reader";

export const generateMetadata = () => featureMetadata("reader");

export default async function ReaderPage() {
  const t = await getTranslations("pages.reader");
  return (
    <Page className="max-w-3xl">
      <PageHeader title={t("title")} description={t("description")} />
      <Reader />
    </Page>
  );
}
