// SPDX-License-Identifier: AGPL-3.0-or-later
import { Page, PageHeader } from "@swar/ui";
import { getTranslations } from "next-intl/server";
import { featureMetadata } from "@/components/feature-page";
import { TtsPlayground } from "@/components/tts/playground";

export const generateMetadata = () => featureMetadata("tts");

export default async function TextToSpeechPage() {
  const t = await getTranslations("pages.tts");
  return (
    <Page>
      <PageHeader title={t("title")} description={t("description")} />
      <TtsPlayground />
    </Page>
  );
}
