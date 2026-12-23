import { and, asc, eq } from "drizzle-orm";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { destinations, resultsShares, users } from "@/lib/db/schema";
import { deliveryAvailable } from "@/lib/delivery/router";
import { listSenders } from "@/lib/mail/senders";
import { dealsState } from "@/lib/revenue/deals";
import { shareChoices } from "@/lib/results-share/choices";
import { isZone } from "@/lib/time/zones";
import type { ReportRow } from "./reports";
import { REPORT_SECTIONS } from "./words";

type Option = { value: string; label: string };

export async function reportChoices(dbx: DbOrTx, viewer: User) {
  const [base, people, channels, senderRows, shares, state, configured] = await Promise.all([
    shareChoices(dbx, viewer),
    dbx.select({ id: users.id, name: users.name }).from(users).where(eq(users.kind, "person")).orderBy(asc(users.name)),
    dbx.select({ id: destinations.id, name: destinations.name }).from(destinations).where(eq(destinations.state, "on")).orderBy(asc(destinations.name)),
    listSenders(dbx),
    dbx.select({ id: resultsShares.id, name: resultsShares.name }).from(resultsShares).where(and(eq(resultsShares.state, "live"))).orderBy(asc(resultsShares.name)),
    dealsState(dbx),
    deliveryAvailable(dbx),
  ]);
  const opt = (rows: Array<{ id: string; name: string }>): Option[] => rows.map((r) => ({ value: r.id, label: r.name }));
  return {
    sites: base.sites,
    // None naming people; revenue and ads a manager's.
    reports: base.reports,
    people: opt(people),
    channels: opt(channels),
    configured,
    senders: senderRows.map((s) => ({ value: s.id, label: `${s.name} <${s.email}>` })),
    shares: opt(shares),
    manager: canManage(viewer),
    timeZone: state.timeZone && isZone(state.timeZone) ? state.timeZone : "UTC",
  };
}

export const newReportDefaults = (name: string, sections: string[], opts: { site?: string | null } = {}) => ({
  name,
  site: opts.site ?? "all",
  sections,
  foldSmall: false,
  frequency: "weekly" as const,
  weekday: 1,
  hour: 8,
  sender: "",
  share: "",
});

export const reportDefaultsOf = (r: ReportRow) => ({
  name: r.name,
  site: r.siteId ?? "all",
  sections: r.sections.filter((x) => (REPORT_SECTIONS as readonly string[]).includes(x)),
  foldSmall: r.foldSmall,
  frequency: r.frequency,
  weekday: r.weekday,
  hour: r.hour,
  sender: r.senderId ?? "",
  share: r.shareId ?? "",
  reports: [...r.reportIds],
});
