// SPDX-License-Identifier: AGPL-3.0-or-later
import { Page, PageHeader } from "@swar/ui";
import { getTranslations } from "next-intl/server";
import { featureMetadata } from "@/components/feature-page";
import { AuditLog } from "@/components/workspace/audit-log";
import { MembersAndRoles } from "@/components/workspace/members-roles";
import { Policy } from "@/components/workspace/policy";
import { Privacy } from "@/components/workspace/privacy";
import { SingleSignOn } from "@/components/workspace/sso";

export const generateMetadata = () => featureMetadata("workspace");

export default async function WorkspacePage() {
  const t = await getTranslations("pages.workspace");
  return (
    <Page className="flex max-w-5xl flex-col gap-10">
      <PageHeader title={t("title")} description={t("description")} />
      <MembersAndRoles />
      <SingleSignOn />
      <Policy />
      <Privacy />
      <AuditLog />
    </Page>
  );
}
