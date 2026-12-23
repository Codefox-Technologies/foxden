import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { and, eq, sql } from "drizzle-orm";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { reportLinkDays, reportLinks, resultsReports } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { openBox, sealBox } from "@/lib/links/secrets";
import { utcDay, visitorKeys } from "@/lib/pages/visits";
import { reportCsvLines } from "./csv";
import { openReport, questionOf, type ReportRow } from "./reports";
import { currentParts, partFp, reportPerson, rideOf } from "./riders";

/**
 * A mailed report's CSV link, `/r/csv/<token>`: it answers the report again for exactly the mail's period. The token
 * is kept as a digest (to find it) and sealed (so a retried send puts the same link in its mail). It lives 14 days
 * and opens only while the mail still carries the report as released, the report names nobody, and the person who
 * released the mail may still read it: answered with their rights, never a manager's.
 * Limits: 30 opens a minute an address (an IPv6 address by its /64); one computation for any number of opens, kept 5
 * minutes. A kept file is held whole in memory, so at most ten are kept.
 */

export const LINK_LIMITS = { days: 14, perMinute: { max: 30, windowMs: 60_000 }, cacheMs: 5 * 60_000, cached: 10 } as const;
const SALT = "growth.report_link";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const DAY = 86_400_000;

const digestOf = (token: string) => createHash("sha256").update(token).digest("hex");
// A release can replace the question under the same report id. Keep the original fingerprint
// with the retry token. Older boxes hold only the token.
function openedLink(row: Pick<LinkRow, "id" | "tokenSealed">) {
  const [token, fp] = openBox(row.tokenSealed, { salt: SALT, aad: row.id })?.split(":") ?? [];
  return token && TOKEN.test(token) ? { token, fp } : null;
}

export async function linkFor(dbx: DbOrTx, mailId: string, reportId: string, period: { key: string; from: string; to: string }, now = new Date(), releasedFp?: string): Promise<string> {
  const fp = releasedFp ?? (await currentParts(dbx, [reportId])).fps.get(reportId);
  if (!fp) throw new Error("Missing report for the CSV link");
  const id = newId("rlk");
  const token = randomBytes(32).toString("base64url");
  await dbx
    .insert(reportLinks)
    .values({ id, tokenDigest: digestOf(token), tokenSealed: sealBox(`${token}:${fp}`, { salt: SALT, aad: id }), reportId, mailId, periodKey: period.key, fromDay: period.from, toDay: period.to, expiresAt: new Date(now.getTime() + LINK_LIMITS.days * DAY), createdAt: now })
    .onConflictDoNothing({ target: [reportLinks.mailId, reportLinks.reportId, reportLinks.periodKey] });
  const [row] = await dbx.select().from(reportLinks).where(and(eq(reportLinks.mailId, mailId), eq(reportLinks.reportId, reportId), eq(reportLinks.periodKey, period.key))).limit(1);
  const kept = row ? openedLink(row)?.token : null;
  if (!kept) throw new Error(`reports: the CSV link of ${reportId} in ${mailId} could not be read back`);
  return kept;
}

export type LinkRow = typeof reportLinks.$inferSelect;
export type Opened = { kind: "csv"; filename: string; body: string } | { kind: "unknown" } | { kind: "ended" };

export async function linkByToken(dbx: DbOrTx, token: string): Promise<LinkRow | null> {
  if (!TOKEN.test(token)) return null;
  const digest = digestOf(token);
  const [row] = await dbx.select().from(reportLinks).where(eq(reportLinks.tokenDigest, digest)).limit(1);
  return row && timingSafeEqual(Buffer.from(row.tokenDigest), Buffer.from(digest)) ? row : null;
}

export const linkMayOpen = (ip: string | null): boolean => rateLimitInfo("growth-report-csv", visitorKeys(ip)[0]!.key, LINK_LIMITS.perMinute).ok;

/**
 * Null unless the mail still carries it as released, the report is live and names nobody, and its releaser may still
 * open it.
 */
export async function linkReport(dbx: DbOrTx, link: LinkRow): Promise<{ report: ReportRow; by: User } | null> {
  const [mail] = await dbx.select().from(resultsReports).where(eq(resultsReports.id, link.mailId)).limit(1);
  if (!mail || mail.state === "archived" || !mail.reportIds.includes(link.reportId) || !mail.releasedBy) return null;
  const part = mail.parts[link.reportId];
  const original = openedLink(link);
  if (!part || !original || (original.fp && original.fp !== part.fp)) return null;
  const by = await reportPerson(dbx, mail.releasedBy);
  if (!by || (part.manager && !canManage(by))) return null;
  const report = await openReport(dbx, by, link.reportId);
  if ("error" in report || report.state !== "live" || partFp(report) !== part.fp || rideOf(report).names) return null;
  if (!original.fp && (report.updatedAt >= link.createdAt || (report.filtersDroppedAt && report.filtersDroppedAt >= link.createdAt))) return null;
  return { report, by };
}

const CACHE = ((globalThis as { __growthReportCsv?: Map<string, { at: number; value: Promise<string | null> }> }).__growthReportCsv ??= new Map());

function csvOnce(key: string, work: () => Promise<string | null>, now: number): Promise<string | null> {
  const had = CACHE.get(key);
  if (had && now - had.at < LINK_LIMITS.cacheMs) return had.value;
  if (CACHE.size >= LINK_LIMITS.cached) CACHE.delete(CACHE.keys().next().value!);
  const value = work().catch((err: unknown) => {
    CACHE.delete(key);
    throw err;
  });
  CACHE.set(key, { at: now, value });
  return value;
}

export const forgetLinkFiles = () => CACHE.clear();

/** A count, never a limit: a day's cap per link let one holder of a forwarded copy use it up for every reader. */
async function countDownload(db: Db, link: LinkRow, now: Date): Promise<void> {
  await db
    .insert(reportLinkDays)
    .values({ linkId: link.id, day: utcDay(now), downloads: 1 })
    .onConflictDoUpdate({ target: [reportLinkDays.linkId, reportLinkDays.day], set: { downloads: sql`${reportLinkDays.downloads} + 1` } });
  if (!link.firstOpenedAt) await db.update(reportLinks).set({ firstOpenedAt: now }).where(and(eq(reportLinks.id, link.id), sql`${reportLinks.firstOpenedAt} IS NULL`));
}

/**
 * Open a CSV link (after the address's limit): the file for exactly the link's days. Its first line never says a
 * filter's value, which may be an id.
 */
export async function openReportLink(db: Db, token: string, now = new Date()): Promise<Opened> {
  const link = await linkByToken(db, token);
  if (!link) return { kind: "unknown" };
  if (link.expiresAt <= now) return { kind: "ended" };
  const found = await linkReport(db, link);
  if (!found) return { kind: "ended" };
  await countDownload(db, link, now);
  const { report, by } = found;
  const generate = async () => {
    const q = questionOf(report, { from: link.fromDay, to: link.toDay });
    if ("error" in q) return null;
    let text = "";
    for await (const line of reportCsvLines(db, report.name, q, { viewer: by, now, line: `${report.name}. ${link.fromDay} to ${link.toDay} (UTC days), made when you opened it.` })) text += line;
    return text;
  };
  // Follower readings can expire or disappear on disconnect between downloads.
  const body = report.dataset === "numbers" ? await generate()
    : await csvOnce(`${link.id}|${link.fromDay}|${link.toDay}|${report.fingerprint}|${by.id}`, generate, now.getTime());
  if (body === null) return { kind: "ended" };
  const slug = report.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "report";
  return { kind: "csv", filename: `${slug}-${link.fromDay}-to-${link.toDay}.csv`, body };
}
