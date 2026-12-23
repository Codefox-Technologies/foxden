import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { bounceMailboxes, dmarcReports, sendingDomains } from "@/lib/db/schema";
import { sendingLimits } from "@/lib/campaigns/limits";
import { domainAllowance, utcDay, type DomainAllowance } from "@/lib/mail/allowance";
import { domainKey, organisationOf, type DmarcCheck, type DomainCheck, type RecordToAdd } from "@/lib/mail/dns";
import { BAD_DAY_SAMPLE, dayAfter } from "@/lib/mail/ramp";
import { domainDays } from "@/lib/mail/ramp-days";
import { RECORD_ABOUT } from "@/lib/mail/words";
import { dmarcSourcesWeek, dmarcWeek, type DmarcWeek } from "./dmarc/store";
import { bouncesWeekWords, dmarcWeekWords, lineWords, REASON_WORDS, REPORTS_WORDS, share, type ArrivalVerdict } from "./arrival-words";

/**
 * Worked out from what is already stored: nothing here asks DNS or a provider. Rates are judged only once
 * `ARRIVAL_SAMPLE` messages went: one complaint in ten is not a verdict.
 */

export const ARRIVAL_SAMPLE = BAD_DAY_SAMPLE;
/** Google's sender guidelines, in basis points: keep under 0.1%, never reach 0.3%. */
export const GOOGLE_COMPLAINT_AIM_BP = 10;
export const GOOGLE_COMPLAINT_NEVER_BP = 30;
/** Above it, someone else sends as you, or a service is not set up. */
export const DMARC_FAIL_SHARE = 0.1;

const RECORDS = ["spf", "dkim", "dmarc"] as const;

export interface VerdictFacts {
  /** The last check, or null when the domain was never checked. */
  checks: Pick<DomainCheck, "spf" | "dkim" | "dmarc"> | null;
  week: { handed: number; hardBounces: number; complaints: number };
  bounceBp: number;
  dmarc: Pick<DmarcWeek, "reports" | "messages" | "failed">;
  everReported: boolean;
  reportAddress: string | null;
  slowStart: { on: boolean; cap: number | null; workspaceLimit: number; words: string };
}

export function verdictOf(f: VerdictFacts): { verdict: ArrivalVerdict; reasons: string[] } {
  const fix: string[] = [];
  const slowly: string[] = [];
  if (!f.checks) slowly.push(REASON_WORDS.unchecked);
  else for (const key of RECORDS) if (f.checks[key].state === "fail") fix.push(REASON_WORDS.recordFails(RECORD_ABOUT[key].label));
  if (f.week.handed >= ARRIVAL_SAMPLE) {
    const rate = share(f.week.complaints, f.week.handed);
    if (f.week.complaints * 10_000 >= GOOGLE_COMPLAINT_NEVER_BP * f.week.handed) fix.push(REASON_WORDS.complaintsNever(rate));
    else if (f.week.complaints * 10_000 >= GOOGLE_COMPLAINT_AIM_BP * f.week.handed) slowly.push(REASON_WORDS.complaintsHigh(rate));
    if (f.week.hardBounces * 10_000 > f.bounceBp * f.week.handed) fix.push(REASON_WORDS.bouncesHigh(share(f.week.hardBounces, f.week.handed), lineWords(f.bounceBp)));
  }
  if (f.dmarc.messages >= ARRIVAL_SAMPLE && f.dmarc.failed >= DMARC_FAIL_SHARE * f.dmarc.messages) fix.push(REASON_WORDS.dmarcFailing(f.dmarc.failed, f.dmarc.messages));
  if (f.slowStart.on && f.slowStart.cap !== null && f.slowStart.cap < f.slowStart.workspaceLimit) slowly.push(REASON_WORDS.slowStart(f.slowStart.words));
  // A quiet week after reports did come (a domain that sent nothing is reported on by nobody) is not a reason.
  if (f.dmarc.reports === 0 && (!f.reportAddress || !f.everReported)) slowly.push(!f.reportAddress ? REASON_WORDS.noMailbox : REASON_WORDS.noReportYet);
  if (fix.length > 0) return { verdict: "fix", reasons: fix };
  if (slowly.length > 0) return { verdict: "slowly", reasons: slowly };
  return { verdict: "ready", reasons: [REASON_WORDS.ready] };
}

/** After any address already there. */
export function withReportAddress(record: string, mailto: string): string {
  if (/(^|;)\s*rua\s*=/i.test(record)) return record.replace(/((?:^|;)\s*rua\s*=\s*)([^;]*)/i, (_, head: string, list: string) => `${head}${list.trim() ? `${list.trim()},` : ""}${mailto}`);
  return `${record.trim().replace(/;\s*$/, "")}; rua=${mailto}`;
}

/**
 * RFC 7489 7.1: a TXT at `<domain>._report._dmarc.<report domain>` lets another organisation's domain take the
 * reports. Under a two-part suffix (`co.uk`) only the same name, or one under the other, counts as the same
 * organisation: a record too many costs nothing, a record missing loses every report.
 */
export function reportAuthorisation(domain: string, reportAddress: string): RecordToAdd | null {
  const reportDomain = domainKey(reportAddress.slice(reportAddress.lastIndexOf("@") + 1));
  const own = domainKey(domain);
  if (!reportDomain || sameOrganisation(own, reportDomain)) return null;
  return { type: "TXT", name: `${own}._report._dmarc.${reportDomain}`, value: "v=DMARC1;" };
}

/** A short label under a country's code, which is a suffix and no company's domain. */
const TWO_PART_SUFFIX = /^[a-z]{2,3}\.[a-z]{2}$/;

function sameOrganisation(a: string, b: string): boolean {
  if (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)) return true;
  const org = organisationOf(a);
  return org === organisationOf(b) && !TWO_PART_SUFFIX.test(org);
}

export interface ArrivalReports {
  address: string | null;
  sentence: string;
  add: RecordToAdd[];
}

/** A failing record that cannot be added from here is fixed first. */
export function dmarcWithReports(domain: string, dmarc: DmarcCheck, reportAddress: string | null): { dmarc: DmarcCheck; reports: ArrivalReports } {
  if (!reportAddress) return { dmarc, reports: { address: null, sentence: REPORTS_WORDS.none, add: [] } };
  const mailto = `mailto:${reportAddress}`;
  const authorise = (at: string): RecordToAdd[] => {
    const r = reportAuthorisation(at, reportAddress);
    return r ? [r] : [];
  };
  const toAdd = dmarc.add.findIndex((r) => r.type === "TXT" && r.value?.startsWith("v=DMARC1"));
  if (toAdd >= 0) {
    const add = dmarc.add.map((r, i) => (i === toAdd ? { ...r, value: withReportAddress(r.value!, mailto) } : r));
    const auth = authorise(domain);
    return { dmarc: { ...dmarc, add }, reports: { address: reportAddress, sentence: [REPORTS_WORDS.inAdd(reportAddress), ...auth.map(() => REPORTS_WORDS.authorise(reportAddress.split("@").pop()!, domain))].join(" "), add: auth } };
  }
  if (dmarc.state === "pass" && dmarc.found) {
    const at = dmarc.at ?? domain;
    const auth = authorise(at);
    const authWords = auth.map(() => REPORTS_WORDS.authorise(reportAddress.split("@").pop()!, at));
    if (dmarc.found.toLowerCase().includes(mailto.toLowerCase())) return { dmarc, reports: { address: reportAddress, sentence: [REPORTS_WORDS.coming(reportAddress), ...authWords].join(" "), add: auth } };
    return {
      dmarc,
      reports: { address: reportAddress, sentence: [REPORTS_WORDS.change(reportAddress), ...authWords].join(" "), add: [{ type: "TXT", name: `_dmarc.${at}`, value: withReportAddress(dmarc.found, mailto) }, ...auth] },
    };
  }
  return { dmarc, reports: { address: reportAddress, sentence: REPORTS_WORDS.fixFirst, add: [] } };
}

export interface ArrivalDomain {
  domainId: string;
  domain: string;
  verdict: ArrivalVerdict;
  reasons: string[];
  checkedAt: Date | null;
  /** Null when never checked. */
  checks: DomainCheck | null;
  reports: ArrivalReports;
  dmarc: DmarcWeek & { words: string };
  failingSources: Array<{ sourceIp: string; messages: number }>;
  week: { handed: number; hardBounces: number; complaints: number; bounceBp: number; words: string };
  today: DomainAllowance;
}

export async function arrivalView(dbx: DbOrTx, now: Date = new Date(), domainId?: string): Promise<ArrivalDomain[]> {
  const live = await dbx
    .select({ id: sendingDomains.id, domain: sendingDomains.domain, checks: sendingDomains.checks, checkedAt: sendingDomains.checkedAt })
    .from(sendingDomains)
    .where(and(isNull(sendingDomains.removedAt), domainId === undefined ? undefined : eq(sendingDomains.id, domainId)))
    .orderBy(asc(sendingDomains.createdAt), asc(sendingDomains.id));
  if (live.length === 0) return [];
  const [box] = await dbx.select({ address: bounceMailboxes.address }).from(bounceMailboxes).where(isNull(bounceMailboxes.removedAt)).limit(1);
  const reportAddress = box?.address ?? null;
  const { bounceBp } = await sendingLimits(dbx);
  const today = utcDay(now);
  const out: ArrivalDomain[] = [];
  for (const d of live) {
    const [allowance, dmarc, failingSources, days, ever] = await Promise.all([
      domainAllowance(dbx, d.id, now),
      dmarcWeek(dbx, d.id, now),
      dmarcSourcesWeek(dbx, d.id, now, 5),
      domainDays(dbx, d.id, dayAfter(today, -6), dayAfter(today, 1)),
      dbx.select({ n: sql<number>`1` }).from(dmarcReports).where(eq(dmarcReports.domainId, d.id)).limit(1),
    ]);
    if (!allowance) continue;
    const week = days.reduce((s, x) => ({ handed: s.handed + x.handed, hardBounces: s.hardBounces + x.hardBounces, complaints: s.complaints + x.complaints }), { handed: 0, hardBounces: 0, complaints: 0 });
    const withReports = d.checks ? dmarcWithReports(d.domain, d.checks.dmarc, reportAddress) : null;
    const { verdict, reasons } = verdictOf({
      checks: d.checks,
      week,
      bounceBp,
      dmarc,
      everReported: ever.length > 0,
      reportAddress,
      slowStart: { on: allowance.rampOn, cap: allowance.cap, workspaceLimit: allowance.workspaceLimit, words: allowance.words },
    });
    out.push({
      domainId: d.id,
      domain: d.domain,
      verdict,
      reasons,
      checkedAt: d.checkedAt,
      checks: d.checks && withReports ? { ...d.checks, dmarc: withReports.dmarc } : null,
      reports: withReports?.reports ?? (reportAddress ? { address: reportAddress, sentence: REPORTS_WORDS.fixFirst, add: [] } : { address: null, sentence: REPORTS_WORDS.none, add: [] }),
      dmarc: { ...dmarc, words: dmarcWeekWords(dmarc, d.domain) },
      failingSources,
      week: { ...week, bounceBp, words: bouncesWeekWords(week, bounceBp, ARRIVAL_SAMPLE) },
      today: allowance,
    });
  }
  return out;
}

export async function listDmarcReports(dbx: DbOrTx, domainId: string, limit: number) {
  return dbx
    .select({
      id: dmarcReports.id,
      orgName: dmarcReports.orgName,
      reportId: dmarcReports.reportId,
      domain: dmarcReports.domain,
      policy: dmarcReports.policy,
      beginsAt: dmarcReports.beginsAt,
      endsAt: dmarcReports.endsAt,
      messages: dmarcReports.messages,
      passed: dmarcReports.passed,
      failed: dmarcReports.failed,
      receivedAt: dmarcReports.receivedAt,
    })
    .from(dmarcReports)
    .where(eq(dmarcReports.domainId, domainId))
    .orderBy(sql`${dmarcReports.endsAt} DESC`, asc(dmarcReports.id))
    .limit(Math.max(1, Math.min(100, Math.floor(limit))));
}
