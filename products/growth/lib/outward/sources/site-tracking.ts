import { eq } from "drizzle-orm";
import { analyticsAskWords, COUNTING_ASK_ID, getAnalyticsSettings } from "@/lib/analytics/settings";
import { COUNTING_PAGES } from "@/lib/analytics/words";
import { canManage } from "@/lib/auth/require";
import { users } from "@/lib/db/schema";
import { getRevenueSettings, ruleChangeWords } from "@/lib/revenue/rules";
import { listTrackedSites, siteAskWords } from "@/lib/revenue/sites";
import { SITE_ASK_COPY } from "@/lib/revenue/words";
import type { OutwardSource, WaitingItem } from "../types";

/**
 * A tool's raise of a site's tracking (made live, a mode up, an address added) or of the rules for asking (id
 * `rules`). Only a person who can manage Growth decides: it is the company's law.
 */
export const siteTrackingSource: OutwardSource = {
  kind: "site_tracking",
  async waiting(dbx, viewer) {
    const decide = viewer.kind !== "agent" && canManage(viewer);
    const sites: WaitingItem[] = (await listTrackedSites(dbx, { waiting: true })).map((v) => ({
      kind: "site_tracking" as const,
      id: v.site.id,
      title: v.site.name,
      detail: siteAskWords(v.site).join(". "),
      href: `/settings/tracking/${v.site.id}`,
      asks: SITE_ASK_COPY.asksSite,
      askedBy: v.site.askedBy ? { id: v.site.askedBy, name: v.askedByName ?? "An agent", agent: v.askedByAgent } : null,
      askedAt: v.site.askedAt!,
      askedFor: null,
      note: v.site.askNote,
      where: [...v.site.hosts, ...v.site.askedHosts].join(", "),
      decide,
    }));
    const counting = await getAnalyticsSettings(dbx);
    if (counting.asked && counting.askedAt) {
      const [asker] = counting.askedBy ? await dbx.select({ name: users.name, kind: users.kind }).from(users).where(eq(users.id, counting.askedBy)).limit(1) : [];
      sites.push({
        kind: "site_tracking",
        id: COUNTING_ASK_ID,
        title: COUNTING_PAGES.title,
        detail: analyticsAskWords(counting).join(". "),
        href: "/settings/tracking#counting",
        asks: COUNTING_PAGES.asks,
        askedBy: counting.askedBy ? { id: counting.askedBy, name: asker?.name ?? "An agent", agent: asker?.kind === "agent" } : null,
        askedAt: counting.askedAt,
        askedFor: null,
        note: counting.askNote,
        where: COUNTING_PAGES.where,
        decide,
      });
    }
    const rules = await getRevenueSettings(dbx);
    if (!rules.askedRules || !rules.askedAt) return sites;
    const [asker] = rules.askedBy ? await dbx.select({ name: users.name, kind: users.kind }).from(users).where(eq(users.id, rules.askedBy)).limit(1) : [];
    const asked: WaitingItem = {
      kind: "site_tracking",
      id: "rules",
      title: SITE_ASK_COPY.rulesTitle,
      detail: Object.entries(rules.askedRules)
        .map(([k, v]) => ruleChangeWords(rules, k, v))
        .join(". "),
      href: "/settings/tracking",
      asks: SITE_ASK_COPY.asksRules,
      askedBy: rules.askedBy ? { id: rules.askedBy, name: asker?.name ?? "An agent", agent: asker?.kind === "agent" } : null,
      askedAt: rules.askedAt,
      askedFor: null,
      note: rules.askNote,
      where: "Every site that is tracked",
      decide,
    };
    return [...sites, asked];
  },
};
