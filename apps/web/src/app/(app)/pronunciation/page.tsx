// SPDX-License-Identifier: AGPL-3.0-or-later
import { Page, PageHeader } from "@swar/ui";
import { getTranslations } from "next-intl/server";
import { featureMetadata } from "@/components/feature-page";
import { PronunciationDictionaries } from "@/components/pronunciation/dictionaries";

export const generateMetadata = () => featureMetadata("pronunciation");

export default async function PronunciationPage() {
  const t = await getTranslations("pages.pronunciation");
  return (
    <Page className="max-w-5xl">
      <PageHeader title={t("title")} description={t("description")} />
      <PronunciationDictionaries />
    </Page>
  );
}
