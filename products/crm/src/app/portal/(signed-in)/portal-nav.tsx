"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CircleUserRound, House, Plus, Users, Wallet } from "lucide-react";
import { cx } from "@/components/ui";
import styles from "../portal.module.css";

const ICONS = { home: House, referrals: Users, earnings: Wallet, account: CircleUserRound, upload: Plus } as const;

export interface PortalNavItem {
  href: string;
  label: string;
  icon: keyof typeof ICONS;
}

/**
 * Nothing here routes into the CRM. Which items exist is a settings read on the server; which one is
 * active is a browser fact.
 */
export function PortalNav({
  items,
  upload,
  label,
  shape,
}: {
  items: readonly PortalNavItem[];
  upload: PortalNavItem | null;
  label: string;
  shape: "pills" | "tabs";
}) {
  const path = usePathname();
  // Every href starts with `/portal`, so home needs an exact match.
  const isActive = (href: string) => (href === "/portal" ? path === "/portal" : path.startsWith(href));
  const tabs = upload ? [...items.slice(0, 2), upload, ...items.slice(2)] : items;

  if (shape === "pills") {
    return (
      <nav aria-label={label}>
        <ul className="flex items-center gap-1">
          {items.map((item) => (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={isActive(item.href) ? "page" : undefined}
                className={cx(
                  "inline-flex h-9 items-center rounded-full px-3.5 text-sm font-medium transition-colors",
                  isActive(item.href)
                    ? "bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]"
                    : "text-muted-foreground hover:bg-[var(--fx-surface-tint)] hover:text-foreground",
                )}
              >
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    );
  }
  return (
    <nav aria-label={label} className={styles.tabbar} data-portal-tabbar>
      {tabs.map((item) => {
        const Icon = ICONS[item.icon];
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={isActive(item.href) ? "page" : undefined}
            className={cx(styles.tab, item === upload && styles.tabCta)}
          >
            <Icon size={20} aria-hidden />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
