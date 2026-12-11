// SPDX-License-Identifier: Apache-2.0
// Layout primitives for the Create window (web + desktop). Navigation data and the
// link component are supplied by the app, so routing stays framework-specific.
import { Slot } from "radix-ui";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "../lib/cn";

export function AppShell({
  sidebar,
  children,
  className,
}: {
  sidebar: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex h-dvh overflow-hidden bg-bg", className)}>
      {sidebar}
      <main id="main" className="min-w-0 flex-1 overflow-y-auto">
        {children}
      </main>
    </div>
  );
}

export function Sidebar({ className, ...props }: ComponentProps<"nav">) {
  return (
    <nav
      className={cn(
        "flex w-60 shrink-0 flex-col gap-4 overflow-y-auto border-r border-border bg-surface-2/60 px-3 py-4 max-md:hidden",
        className,
      )}
      {...props}
    />
  );
}

export function SidebarSection({
  title,
  children,
  className,
}: {
  title?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-0.5", className)}>
      {title ? (
        <div className="px-2 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">
          {title}
        </div>
      ) : null}
      <ul className="flex flex-col gap-0.5">{children}</ul>
    </div>
  );
}

export interface SidebarItemProps extends ComponentProps<"a"> {
  active?: boolean;
  /** Render the child (e.g. a framework Link) instead of an <a>. */
  asChild?: boolean;
}

export function SidebarItem({ active, asChild, className, ...props }: SidebarItemProps) {
  const Comp = asChild ? Slot.Root : "a";
  return (
    <li>
      <Comp
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex h-8 items-center gap-2.5 rounded-md px-2 text-sm text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg [&_svg]:size-4 [&_svg]:shrink-0",
          active && "bg-surface text-fg font-medium shadow-panel [&_svg]:text-accent",
          className,
        )}
        {...props}
      />
    </li>
  );
}

export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("flex flex-wrap items-end justify-between gap-4 pb-6", className)}>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description ? <p className="text-sm text-fg-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex gap-2">{actions}</div> : null}
    </header>
  );
}

export function Page({ className, ...props }: ComponentProps<"div">) {
  return (
    <div className={cn("mx-auto w-full max-w-6xl px-6 py-8 md:px-10", className)} {...props} />
  );
}

/** Visually hidden until focused; lets keyboard users jump past the sidebar. */
export function SkipLink({ children = "Skip to content" }: { children?: ReactNode }) {
  return (
    <a
      href="#main"
      className="sr-only z-50 rounded-md bg-ink px-3 py-2 text-ink-fg focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
    >
      {children}
    </a>
  );
}
