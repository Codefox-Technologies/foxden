"use client";
import { PAGE_MAX } from "@/app/components/Page";
import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { SETTINGS_PAGE_NAMES } from "@codefox/shared/access";
import { SettingsMenu } from "@/packages/brand/react/Layouts";
import { settingsMenu } from "@/packages/brand/react/settings-menu";
import { HeadBand, SectionHead } from "@/packages/brand/react/Frame";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import styles from "./Admin.module.css";
import { PHONE, useInAdmin } from "./InAdmin";
import type { CapeInAdmin } from "@/lib/config/in-admin";

/**
 * Settings' menu, one screen per line, in the order drawn: its route (`/admin/<slug>`, "" for Numbers, the first page), the name
 * a person reads, its icon and its group. A new screen is one line here. People, Updates, Activity log and the Server
 * group wear the suite's words (`@codefox/shared/access`), so they read the same in every product.
 */
const SECTIONS: { slug: string; label: string; icon: IconName; group: string }[] = [
  { slug: "", label: "Numbers", icon: "hash", group: "workspace" },
  { slug: "hours", label: "Opening hours", icon: "clock", group: "workspace" },
  { slug: "calling", label: "Calling rules", icon: "shield-check", group: "workspace" },
  { slug: "recording", label: "Recording and AI", icon: "mic", group: "workspace" },
  { slug: "provider", label: "Phone provider", icon: "plug", group: "workspace" },
  { slug: "users", label: SETTINGS_PAGE_NAMES.people, icon: "users", group: "workspace" },
  { slug: "updates", label: SETTINGS_PAGE_NAMES.updates, icon: "download", group: "server" },
  { slug: "access-log", label: SETTINGS_PAGE_NAMES.activity, icon: "activity", group: "server" },
];
/** Cape's own shelves, in order, between the suite's parts; Server, the suite's last, follows them. */
const href = (slug: string) => `/admin${slug ? `/${slug}` : ""}`;
/** The Settings area's width, the band's text and the menu beside the screen on one column. */
const SETTINGS_MAX = PAGE_MAX;

/**
 * The menu, by the library's rules (`settingsMenu`). A setting has one home. While Admin manages people, People is
 * Admin's page: its row leads there for the suite's Owner, and so does its route. While Admin is connected, updates are Admin's too (its
 * console updates and restarts every product from one page), so Updates leaves the menu, its route leads there, and the
 * suite's Owner (`opensAdmin`) is offered the Server row into Admin. Cape's own Activity log stays Cape's. Every
 * section is for the people who manage Cape: the area is theirs.
 */
export function settingsRows(inAdmin: CapeInAdmin, opensAdmin: boolean, current?: string) {
  return settingsMenu({
    pages: SECTIONS.map(row => ({
      id: row.slug,
      group: row.group,
      href: href(row.slug),
      label: row.label,
      blurb: "",
      icon: <Icon name={row.icon} />,
      alone: row.slug === "updates",
      adminHolds: row.slug === "users" ? "people" as const : undefined,
    })),
    manage: true,
    opensAdmin,
    inAdmin,
    serverUrl: inAdmin.setup,
    current,
    serverIcon: <Icon name="server" />,
  });
}

/**
 * The Settings area's frame (Fennec's settings, ported): one head band naming the area, then the grouped menu beside
 * the screen (the library's `SettingsMenu`). On a narrow area the menu folds into the library's picker over the
 * screen, which closes once a section is chosen. Drawn once by the template, so each screen draws only its own heading
 * and body (`AdminPage`).
 */
export function SettingsFrame({ opensAdmin, children }: { opensAdmin: boolean; children: ReactNode }) {
  const path = usePathname();
  const current = SECTIONS.find(row => path === href(row.slug));
  const nav = settingsRows(useInAdmin(), opensAdmin, current?.slug);
  return <>
    <HeadBand composition="workspace" maxWidth={SETTINGS_MAX}>
      <PageHeader title="Settings" description={`How ${PHONE} takes and places calls, who can use it, and what it keeps.`} />
    </HeadBand>
    <div className={styles.area}><div className={styles.frame}>
      <SettingsMenu nav={nav} label="Settings sections" linkAs={Link} headingLevel={2} className={styles.menu} />
      <div className={styles.screen}>{children}</div>
    </div></div>
  </>;
}

/**
 * One settings screen inside the frame: its icon and name, one plain sentence of what it is for and its own buttons
 * (`actions`), what it counts (`scope`, a `ScopeLine`), then its settings.
 */
export default function AdminPage({ title, description, actions, scope, children }: {
  title: ReactNode; description?: ReactNode; actions?: ReactNode; scope?: ReactNode; children?: ReactNode;
}) {
  const path = usePathname();
  const icon = SECTIONS.find(row => path === href(row.slug))?.icon;
  return <>
    <div className={styles.screenHead}>
      <SectionHead title={<>{icon && <span className="fx-layout-icon" aria-hidden><Icon name={icon} /></span>}{title}</>}
        aside={description} actions={actions} />
      {scope}
    </div>
    <div className={styles.body}>{children}</div>
  </>;
}
