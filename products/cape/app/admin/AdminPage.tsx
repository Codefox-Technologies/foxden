"use client";
import type { ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { HeadBand } from "@/packages/brand/react/Frame";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Tabs } from "@/packages/brand/react/Tabs";
import styles from "./Admin.module.css";
import { useInAdmin } from "./InAdmin";

const SECTIONS = [["", "Setup"], ["provider", "Provider"], ["numbers", "Numbers"], ["queue", "Queue"], ["transfers", "Transfers"], ["do-not-call", "Do not call"], ["lists", "Lists"], ["campaigns", "Campaigns"], ["outcome-sets", "Outcome sets"], ["calling", "Calling"], ["hours", "Hours"], ["users", "People"], ["recording", "Recording"], ["ai", "AI"], ["fennec", "Fennec"], ["updates", "Updates"], ["access-log", "Activity log"]] as const;
const href = (slug: string) => `/admin${slug ? `/${slug}` : ""}`;

/**
 * The pages every product has wear the suite's names (`SETTINGS_PAGE_NAMES` in `@codefox/shared/access`: People,
 * Updates, Activity log) and the server's two come last; the slugs are the routes and stay.
 *
 * Admin's settings frame (canon §4, the shape Culpeo's settings take): one head band holding the section's title, its
 * sentence and what it counts (`scope`, a `ScopeLine`), with the seventeen sections as the library's tab strip along the
 * band's foot; then the section's settings. The strip scrolls on a phone and keeps this section's tab in view; from 640 px
 * it wraps onto a second line (`.sections`), so every tab is in view.
 */
export default function AdminPage({ title, description, actions, scope, children }: {
  title: ReactNode; description?: ReactNode; actions?: ReactNode; scope?: ReactNode; children?: ReactNode;
}) {
  const path = usePathname();
  const router = useRouter();
  const inAdmin = useInAdmin();
  // A setting has one home. While Admin manages people, People is Admin's page. While Admin is connected, updates are
  // Admin's too (its console updates and restarts every product from one page), so the Updates tab is not drawn and
  // its route leads there. Cape's own Activity log stays Cape's.
  const sections = SECTIONS.filter(([slug]) => !(slug === "updates" && inAdmin.setup)).map(([slug, label]) => ({
    value: slug || "setup", label, href: slug === "users" && inAdmin.people ? inAdmin.people : href(slug),
  }));
  const current = SECTIONS.find(([slug]) => path === href(slug));
  return <>
    <HeadBand maxWidth={1180}>
      <PageHeader title={title} description={description} actions={actions}>{scope}</PageHeader>
      <Tabs flush className={styles.sections} label="Settings sections" value={current ? current[0] || "setup" : undefined}
        onNavigate={to => (/^https?:/.test(to) ? window.location.assign(to) : router.push(to))} items={sections} />
    </HeadBand>
    <div className={styles.body}>{children}</div>
  </>;
}
