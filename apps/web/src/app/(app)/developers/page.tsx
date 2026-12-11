// SPDX-License-Identifier: AGPL-3.0-or-later
import { Page, PageHeader } from "@swar/ui";
import { getTranslations } from "next-intl/server";
import { ApiKeys } from "@/components/developers/api-keys";
import { Quickstart } from "@/components/developers/quickstart";
import { Usage } from "@/components/developers/usage";
import { Webhooks } from "@/components/developers/webhooks";
import { featureMetadata } from "@/components/feature-page";

export const generateMetadata = () => featureMetadata("developers");

export default async function DevelopersPage() {
  const t = await getTranslations("pages.developers");
  return (
    <Page className="flex max-w-5xl flex-col gap-10">
      <PageHeader title={t("title")} description={t("description")} />
      <ApiKeys />
      <Usage />
      <Webhooks />
      <Quickstart />
    </Page>
  );
}
