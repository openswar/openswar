// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import { SidebarItem, SidebarSection } from "@swar/ui";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { activeKey, NAV } from "./nav";

/** Sections of links, shared by the desktop sidebar and the mobile drawer. */
export function NavList({ onNavigate }: { onNavigate?: () => void }) {
  const t = useTranslations("nav");
  const common = useTranslations("common");
  const current = activeKey(usePathname());
  return (
    <>
      {NAV.map((section) => (
        <SidebarSection
          key={section.key ?? "top"}
          title={section.key ? t(`sections.${section.key}`) : undefined}
        >
          {section.items.map(({ key, href, icon: Icon, soon }) => (
            <SidebarItem key={key} asChild active={current === key}>
              <Link
                href={href}
                onClick={() => onNavigate?.()}
                className={soon && current !== key ? "text-fg-muted" : undefined}
              >
                <Icon aria-hidden />
                <span className="flex-1">{t(`items.${key}`)}</span>
                {soon ? (
                  <span className="rounded-full border border-border px-1.5 text-[10px] leading-4 font-medium text-fg-muted">
                    {common("soon")}
                  </span>
                ) : null}
              </Link>
            </SidebarItem>
          ))}
        </SidebarSection>
      ))}
    </>
  );
}
