import { dayWords } from "@/lib/time/words";
import { Facts } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { answerShareAskAction } from "@/components/analytics/share/actions";
import { HEAD } from "@/lib/brand/head";
import { answerReportAskAction } from "@/components/analytics/reports/actions";
import { deliveryProblem, decidesReport, listReports, maskAddress, reportAsked, reportWaits, type RecipientRow, type ReportRow } from "@/lib/results-reports/reports";
import { whenWords } from "@/lib/results-reports/schedule";
import { REPORT_LIMITS, REPORT_SECTION_WORDS, type ReportSection } from "@/lib/results-reports/words";
import type { WaitingItem } from "@/lib/outward/types";
import { decidesShare, getShare, SHARE_LIMITS, shareAsked, shareWaits, type ShareRow } from "@/lib/results-share/shares";
import { PERIOD_WORDS, SECTION_WORDS, type SharePeriod, type ShareSection } from "@/lib/results-share/words";
import { savedViews, trackedSites } from "@/lib/db/schema";
import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { currentParts } from "@/lib/reports/riders";
import { ReviewBody, ReviewParts } from "../ReviewBody";
import type { Call } from "../types";
import type { AreaReviews } from "./index";

/**
 * Drawn as what anyone with the link would see. Release and Send back are for a person who decides it (a
 * manager when it shares revenue), never an agent.
 */

const form = (act: (prev: never, form: FormData) => Promise<unknown>): Call => ({ shape: "form", act: act as unknown as Extract<Call, { shape: "form" }>["act"], fields: {} });

export function ChangeList({ now, was, facts = false }: { now: Record<string, string>; was: Record<string, string> | null; facts?: boolean }) {
  if (facts) return <Facts columns={2} items={Object.entries(now).map(([label, value]) => ({ key: label, label, value: <ChangeValue now={value} was={was ? (was[label] ?? "None") : null} /> }))} />;
  return <ReviewParts groups={[{ rows: Object.entries(now).map(([label, value]) => ({ label, was: was && was[label] !== value ? (was[label] ?? "None") : null, now: value })) }]} />;
}

function ChangeValue({ now, was }: { now: string; was: string | null }) {
  if (was === null || was === now) return <span>{now}</span>;
  return (
    <>
      <span className="growth-review-was">{was}</span>
      <Icon name="arrow-right" size={14} />
      <span className="growth-review-now">{now}</span>
    </>
  );
}

/** Read the way the fingerprint reads them. */
export async function settingRows(db: Db, s: ShareRow, released?: ShareRow["parts"]): Promise<Record<string, string>> {
  const ids = [s.siteId, s.viewId].filter((x): x is string => !!x);
  const [sites, views] = ids.length
    ? await Promise.all([db.select({ id: trackedSites.id, name: trackedSites.name }).from(trackedSites).where(inArray(trackedSites.id, ids)), db.select({ id: savedViews.id, name: savedViews.name }).from(savedViews).where(inArray(savedViews.id, ids))])
    : [[], []];
  const name = (rows: Array<{ id: string; name: string }>, id: string | null) => (id ? (rows.find((r) => r.id === id)?.name ?? id) : null);
  // Its saved reports and board by name, each marked where it changed since the link's release.
  const riders = await currentParts(db, [...s.reportIds, ...(s.boardId ? [s.boardId] : [])]);
  const rider = (id: string) => `${riders.reports.get(id)?.name ?? riders.boards.get(id)?.name ?? "Removed"}${released && released[id]?.fp !== s.parts[id]?.fp ? " (changed)" : ""}`;
  return {
    "What it shows": s.sections.map((x) => SECTION_WORDS[x as ShareSection] ?? x).join(", ") || "Saved reports only",
    ...(s.reportIds.length ? { "Saved reports": s.reportIds.map(rider).join(", ") } : {}),
    ...(s.boardId ? { Board: rider(s.boardId) } : {}),
    ...(s.funnelIds.length ? { Funnels: `${s.funnelIds.length} chosen` } : {}),
    Site: name(sites, s.siteId) ?? "Every site",
    ...(s.viewId ? { "Saved view": name(views, s.viewId) ?? s.viewId } : {}),
    "Viewers may pick": s.periods.map((p) => PERIOD_WORDS[p as SharePeriod] ?? p).join(", "),
    Ends: s.endsAt ? dayWords(new Date(s.endsAt).toISOString()) : "No end date",
    Password: s.passwordSetAt ? "Yes" : "No",
    "Inside your own website": s.embed ? "Allowed" : "No",
    "Rows under 5 visitors": s.foldSmall ? "Folded" : "Shown",
  };
}

/** Read the way its fingerprint reads them. */
export async function mailRows(db: Db, r: ReportRow, recipients: ReadonlyArray<RecipientRow & { name: string | null; destinationName: string | null }>, released?: ReportRow["parts"]): Promise<Record<string, string>> {
  // Its saved reports by name, each marked where it changed since the mail's release.
  const riders = await currentParts(db, r.reportIds);
  const rider = (id: string) => `${riders.reports.get(id)?.name ?? "Removed"}${released && released[id]?.fp !== r.parts[id]?.fp ? " (changed)" : ""}`;
  return {
    "Subject starts with": r.name,
    "What it holds": r.sections.map((s) => REPORT_SECTION_WORDS[s as ReportSection] ?? s).join(", ") || "Saved reports only",
    ...(r.reportIds.length ? { "Saved reports": r.reportIds.map(rider).join(", ") } : {}),
    When: whenWords(r),
    To: recipients.map((x) => (x.kind === "member" ? x.name : x.kind === "address" ? maskAddress(x.address) : x.destinationName)).filter(Boolean).join(", ") || "Nobody",
  };
}

export const analyticsReviews: AreaReviews = {
  async results_report(db, user, item: WaitingItem) {
    const v = (await listReports(db)).find((x) => x.report.id === item.id);
    if (!v || !reportWaits(v.report, v.recipients.some((x) => x.pending))) return null;
    const r = v.report;
    const after = reportAsked(r);
    const now = await mailRows(db, after, v.recipients, r.state === "waiting" ? undefined : r.parts);
    const was = r.state === "waiting" ? null : await mailRows(db, r, v.recipients.filter((x) => !x.pending));
    const decide = decidesReport(user, after, v.recipients);
    const outside = v.recipients.some((x) => x.kind === "address");
    return {
      body: (
        <ReviewBody item={item} when={r.state === "waiting" ? `Starts once you release it, then ${whenWords(after)}` : "From the next send once you release it"} facts={<>
            <li>
              <Icon name="mail" size={14} />
              {item.where}
            </li></>} thing={<><ChangeList now={now} was={was} />
            <p className="growth-muted">Words and figures only; outside addresses never get revenue, and each reader can stop it with one press.</p></>} />
      ),
      decision: decide
        ? {
            confirm: r.state === "waiting" ? `It goes ${whenWords(after)}, to everyone named.` : "The next send holds the change.",
            blocked: (await deliveryProblem(db, after, v.recipients))?.error ?? null,
            release: form(answerReportAskAction.bind(null, r.id, true, r.fingerprint)),
            done: { words: `Released. ${r.name} ${r.state === "waiting" ? "is on" : "is changed"}.` },
            sendBack: form(answerReportAskAction.bind(null, r.id, false, "")),
            sendBackDone: r.state === "waiting" ? "Sent back. The mail will never send." : "Sent back. The mail sends as it was.",
            reason: true,
            reasonMax: REPORT_LIMITS.note,
          }
        : null,
      readOnly: decide ? null : <p className="growth-muted">{after.sections.includes("revenue") || outside ? `A person who can manage ${HEAD.place} decides a mail with revenue or with outside addresses.` : "An assistant never decides what it asked for."}</p>,
    };
  },
  async results_share(db, user, item: WaitingItem) {
    const row = await getShare(db, item.id);
    if (!row || !shareWaits(row)) return null;
    const after = shareAsked(row);
    const now = await settingRows(db, after, row.state === "live" ? row.parts : undefined);
    const was = row.state === "live" ? await settingRows(db, row) : null;
    const decide = decidesShare(user, after);
    return {
      body: (
        <ReviewBody item={item} thing={<><ChangeList now={now} was={was} />
            <p className="growth-muted">The page never shows a person, an address, a deal or a single visit; only counts and the names of pages, channels and steps.</p></>} />
      ),
      decision: decide
        ? {
            confirm: row.state === "waiting" ? "Anyone who has the link can open it at once, without signing in." : "The live link shows the change at once, to anyone who has it.",
            blocked: null,
            release: form(answerShareAskAction.bind(null, row.id, true, row.fingerprint)),
            done: { words: `Released. ${row.name} ${row.state === "waiting" ? "opens now" : "is changed"}.` },
            sendBack: form(answerShareAskAction.bind(null, row.id, false, "")),
            sendBackDone: row.state === "waiting" ? "Sent back. The link will never open." : "Sent back. The link stays as it was.",
            reason: true,
            reasonMax: SHARE_LIMITS.note,
          }
        : null,
      readOnly: decide ? null : <p className="growth-muted">{after.sections.includes("revenue") ? `A person who can manage ${HEAD.place} decides a link that shares revenue.` : "An assistant never decides what it asked for."}</p>,
    };
  },
};
