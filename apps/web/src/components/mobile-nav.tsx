// SPDX-License-Identifier: AGPL-3.0-or-later
"use client";
import { Button, Dialog, DialogContent, DialogTitle, DialogTrigger } from "@swar/ui";
import { MenuIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Brand } from "./brand";
import { NavList } from "./nav-list";

/** Top bar with a navigation drawer, shown below the md breakpoint. */
export function MobileNav() {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  return (
    <div className="sticky top-0 z-40 flex h-12 items-center gap-2 border-b border-border bg-bg/90 px-3 backdrop-blur md:hidden">
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={t("nav.label")}>
            <MenuIcon aria-hidden />
          </Button>
        </DialogTrigger>
        <DialogContent
          closeLabel={t("common.close")}
          className="top-0 left-0 h-dvh max-w-72 translate-x-0 translate-y-0 content-start overflow-y-auto rounded-none rounded-r-xl p-3"
        >
          <DialogTitle className="sr-only">{t("nav.label")}</DialogTitle>
          <nav aria-label={t("nav.label")} className="flex flex-col gap-4 pt-8">
            <NavList onNavigate={() => setOpen(false)} />
          </nav>
        </DialogContent>
      </Dialog>
      <Brand name={t("common.appName")} />
    </div>
  );
}
