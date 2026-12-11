// SPDX-License-Identifier: AGPL-3.0-or-later
import { Page, PageHeader } from "@swar/ui";
import { getTranslations } from "next-intl/server";
import { featureMetadata } from "@/components/feature-page";
import { SttWorkspace } from "@/components/stt/workspace";

export const generateMetadata = () => featureMetadata("stt");

export default async function SpeechToTextPage() {
  const t = await getTranslations("pages.stt");
  return (
    <Page className="max-w-4xl">
      <PageHeader title={t("title")} description={t("description")} />
      <SttWorkspace />
    </Page>
  );
}
