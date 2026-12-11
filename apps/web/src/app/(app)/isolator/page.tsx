// SPDX-License-Identifier: AGPL-3.0-or-later
import { Page, PageHeader } from "@swar/ui";
import { getTranslations } from "next-intl/server";
import { featureMetadata } from "@/components/feature-page";
import { Isolator } from "@/components/isolator/isolator";

export const generateMetadata = () => featureMetadata("isolator");

export default async function IsolatorPage() {
  const t = await getTranslations("pages.isolator");
  return (
    <Page className="max-w-4xl">
      <PageHeader title={t("title")} description={t("description")} />
      <Isolator />
    </Page>
  );
}
