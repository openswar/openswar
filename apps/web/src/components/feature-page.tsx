// SPDX-License-Identifier: AGPL-3.0-or-later
// Placeholder page for an IA route whose feature is not built yet: title,
// description and an empty state, all localised.
import { Badge, EmptyState, Page, PageHeader } from "@swar/ui";
import { getTranslations } from "next-intl/server";
import { type NavKey, navItem } from "./nav";

export async function FeaturePage({ page }: { page: Exclude<NavKey, "home"> }) {
  const t = await getTranslations(`pages.${page}`);
  const common = await getTranslations("common");
  const { icon } = navItem(page);
  return (
    <Page>
      <PageHeader title={t("title")} description={t("description")} />
      <EmptyState
        icon={icon}
        title={t("emptyTitle")}
        description={t("emptyBody")}
        actions={<Badge tone="outline">{common("comingSoon")}</Badge>}
      />
    </Page>
  );
}

export async function featureMetadata(page: Exclude<NavKey, "home">) {
  const t = await getTranslations(`pages.${page}`);
  return { title: t("title"), description: t("description") };
}
