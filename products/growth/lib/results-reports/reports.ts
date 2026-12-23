import { createHash, randomBytes } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { destinations, resultsReportRecipients, resultsReports, resultsReportSends, resultsShares, senders, trackedSites, users, type ReportChange, type RiderPart } from "@/lib/db/schema";
import { deliveryAvailable } from "@/lib/delivery/router";
import { defaultSender, senderOf } from "@/lib/mail/senders";
import { addsManagerPart, currentParts, partsNeedManager, rideOf, riderParts, RIDE_LIMIT } from "@/lib/reports/riders";
import { REPORT_REFUSE as RIDE_REFUSE } from "@/lib/reports/words";
import { newId } from "@/lib/ids";
import { openBox, sealBox } from "@/lib/links/secrets";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { madeByTool, mustAsk, type Via } from "@/lib/outward/hold";
import { dealsState } from "@/lib/revenue/deals";
import { isZone } from "@/lib/time/zones";
import { nextSendAt } from "./schedule";
import { REPORT_LIMITS, REPORT_REFUSE, REPORT_SECTIONS } from "./words";

/**
 * A Results mail: what it holds, when it goes, from which sender, and to whom. A person's mail is on at once; a
 * tool's waits for a person while the hold is on, and so does a tool's widening of a live mail, which waits beside it
 * while the mail keeps sending what was released. Pause, archive and a recipient removed never wait; only a person
 * resumes. A release is bound to what the person read.
 */

export type ReportRow = typeof resultsReports.$inferSelect;
export type RecipientRow = typeof resultsReportRecipients.$inferSelect;
type Shape = Pick<ReportRow, "name" | "siteId" | "viewId" | "sections" | "funnelIds" | "foldSmall" | "frequency" | "weekday" | "hour" | "senderId" | "shareId" | "reportIds" | "parts">;

export interface ReportInput {
  name?: unknown;
  site_id?: unknown;
  sections?: unknown;
  fold_small?: unknown;
  frequency?: unknown;
  weekday?: unknown;
  hour?: unknown;
  sender_id?: unknown;
  share_id?: unknown;
  /** People who can use Growth, by id. On a change: added to those it has. */
  members?: unknown;
  /** Outside addresses (a manager's only). On a change: added. */
  addresses?: unknown;
  /** Slack or Teams channels, by destination id. On a change: added. */
  destination_ids?: unknown;
  /** A person adding back an address that asked to stop, having been told. */
  add_stopped?: unknown;
  note?: unknown;
  /** A person's Save: the fingerprint of the mail its dialog showed, which a release of a waiting mail must match. */
  fingerprint?: unknown;
  report_ids?: unknown;
}

const SALT = "growth.results_report.stop";
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const list = (v: unknown): string[] | null => (Array.isArray(v) ? v.map(String).map((s) => s.trim()).filter(Boolean) : typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : v === undefined || v === null ? null : null);
const flag = (v: unknown) => v === true || v === "true" || v === "on";
const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;
export const addressDigest = (address: string) => digest(`address:${address.trim().toLowerCase()}`);

/** A stop link's token: 32 random bytes, kept as its digest and sealed (the recipient's id as associated data). */
export function newStop(recipientId: string): { token: string; stopDigest: string; stopSealed: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, stopDigest: digest(token), stopSealed: sealBox(token, { salt: SALT, aad: recipientId }) };
}
export const stopDigestOf = (token: string) => digest(token);
export const openStop = (r: Pick<RecipientRow, "id" | "stopSealed">): string | null => (r.stopSealed ? openBox(r.stopSealed, { salt: SALT, aad: r.id }) : null);

/** What a person reads before releasing: a change to any of it is a new fingerprint. */
export function reportFingerprint(s: Shape, recipients: ReadonlyArray<Pick<RecipientRow, "kind" | "userId" | "addressDigest" | "destinationId">>): string {
  const who = recipients.map((r) => `${r.kind}:${r.userId ?? r.addressDigest ?? r.destinationId}`).sort();
  // The name starts the subject and the channel summary: part of what a person releases.
  const riders = s.reportIds.length ? [[...s.reportIds].sort(), Object.entries(s.parts).sort(([a], [b]) => a.localeCompare(b)).map(([id, p]) => [id, p.fp, p.manager])] : [];
  const parts = [s.name, ...riders, [...s.sections].sort(), [...s.funnelIds].sort(), s.siteId, s.viewId, s.frequency, s.weekday, s.hour, s.senderId, s.shareId, s.foldSmall, who];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

const changeOf = (s: Shape): ReportChange => ({ ...s, frequency: s.frequency as "weekly" | "monthly" });
const asked = (row: ReportRow): ReportRow => (row.askedChange ? { ...row, ...row.askedChange } : row);
export const reportAsked = asked;

/** A recipient that counts: not removed. `withPending` includes those a tool added that wait. */
const liveRecipients = (dbx: DbOrTx, reportId: string) =>
  dbx.select().from(resultsReportRecipients).where(and(eq(resultsReportRecipients.reportId, reportId), isNull(resultsReportRecipients.removedAt))).orderBy(asc(resultsReportRecipients.addedAt));

export async function readShape(dbx: DbOrTx, by: User, input: ReportInput, was: Shape | null): Promise<Refused | Shape> {
  const name = input.name === undefined && was ? was.name : typeof input.name === "string" ? input.name.trim().replace(/\s+/g, " ") : "";
  if (!name || name.length > REPORT_LIMITS.name) return { error: REPORT_REFUSE.name };
  let siteId = was?.siteId ?? null;
  if (input.site_id !== undefined) {
    const raw = typeof input.site_id === "string" ? input.site_id.trim() : "";
    siteId = null;
    if (raw && raw !== "all") {
      const [site] = await dbx.select({ id: trackedSites.id }).from(trackedSites).where(eq(trackedSites.id, raw)).limit(1);
      if (!site) return { error: REPORT_REFUSE.site(raw) };
      siteId = site.id;
    }
  }
  // A saved view's filters stay locked on the mail, for the site it was made of (views are retired: none can be added).
  const viewId = was?.viewId ?? null;
  if (viewId && siteId !== was!.siteId) return { error: REPORT_REFUSE.viewSite };
  const riders = await readRiders(dbx, by, input, was);
  if ("error" in riders) return riders;
  const sections = input.sections === undefined && was ? was.sections : list(input.sections);
  // A mail holds something: a section or a saved report.
  if (!sections || (!sections.length && !riders.reportIds.length) || sections.some((s) => !(REPORT_SECTIONS as readonly string[]).includes(s) && !was?.sections.includes(s))) return { error: REPORT_REFUSE.sections };
  const frequency = input.frequency === undefined ? (was?.frequency ?? "weekly") : input.frequency;
  if (frequency !== "weekly" && frequency !== "monthly") return { error: REPORT_REFUSE.frequency };
  const weekday = input.weekday === undefined ? (was?.weekday ?? 1) : Number(input.weekday);
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) return { error: REPORT_REFUSE.weekday };
  const hour = input.hour === undefined ? (was?.hour ?? 8) : Number(input.hour);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return { error: REPORT_REFUSE.hour };
  let senderId = was?.senderId ?? null;
  if (input.sender_id !== undefined) {
    const raw = typeof input.sender_id === "string" ? input.sender_id.trim() : "";
    senderId = null;
    if (raw) {
      const [s] = await dbx.select({ id: senders.id }).from(senders).where(and(eq(senders.id, raw), isNull(senders.archivedAt))).limit(1);
      if (!s) return { error: REPORT_REFUSE.sender(raw) };
      senderId = s.id;
    }
  }
  let shareId = was?.shareId ?? null;
  if (input.share_id !== undefined) {
    const raw = typeof input.share_id === "string" ? input.share_id.trim() : "";
    shareId = null;
    if (raw) {
      const [s] = await dbx.select({ id: resultsShares.id }).from(resultsShares).where(and(eq(resultsShares.id, raw), eq(resultsShares.state, "live"))).limit(1);
      if (!s) return { error: REPORT_REFUSE.share(raw) };
      shareId = s.id;
    }
  }
  return {
    name,
    siteId,
    viewId,
    sections: REPORT_SECTIONS.filter((s) => sections.includes(s)),
    // Funnels are retired: a mail that held one lets go of it at its next change.
    funnelIds: [],
    foldSmall: input.fold_small === undefined ? (was?.foldSmall ?? false) : flag(input.fold_small),
    frequency,
    weekday,
    hour,
    senderId,
    shareId,
    ...riders,
  };
}

/**
 * The saved reports a mail carries, each one this person may put there: one they may open, live, naming nobody;
 * revenue and ads a manager's. One it already carried keeps its released fingerprint, so a change since stays out of
 * the sends until a person releases it.
 */
async function readRiders(dbx: DbOrTx, by: User, input: ReportInput, was: Shape | null): Promise<Refused | Pick<Shape, "reportIds" | "parts">> {
  const reportIds = input.report_ids === undefined ? (was?.reportIds ?? []) : [...new Set(list(input.report_ids) ?? [])];
  if (reportIds.length > RIDE_LIMIT) return { error: RIDE_REFUSE.rideTooMany };
  const old = was?.parts ?? {};
  const fresh = await riderParts(dbx, by, reportIds.filter((id) => !old[id]));
  if ("error" in fresh) return fresh;
  const parts: Record<string, RiderPart> = {};
  for (const id of reportIds) parts[id] = old[id] ?? fresh.parts[id]!;
  return { reportIds, parts };
}

/** The recipients a dialog or a tool names, checked: people who can use Growth, addresses (a manager's), channels. */
async function readRecipients(dbx: DbOrTx, by: User, input: ReportInput, had: readonly RecipientRow[], reportId: string, via: Via): Promise<Refused | Array<typeof resultsReportRecipients.$inferInsert>> {
  const out: Array<typeof resultsReportRecipients.$inferInsert> = [];
  const members = list(input.members) ?? [];
  if (members.length) {
    const found = await dbx.select({ id: users.id }).from(users).where(and(inArray(users.id, members), eq(users.kind, "person")));
    const known = new Set(found.map((u) => u.id));
    const missing = members.find((m) => !known.has(m));
    if (missing) return { error: REPORT_REFUSE.member(missing) };
    for (const m of new Set(members)) {
      const before = had.find((r) => r.kind === "member" && r.userId === m);
      if (before && !before.removedAt) continue;
      // A member who pressed Stop: their own no, as an address's is (never a tool's to undo; the member themselves may).
      if (before?.removedHow === "unsubscribe" && (madeByTool(by, via) || (!flag(input.add_stopped) && by.id !== m))) return { error: REPORT_REFUSE.memberStopped(m) };
      out.push({ id: before?.id ?? newId("rrr"), reportId, kind: "member", userId: m, addedBy: by.id });
    }
  }
  const addresses = (list(input.addresses) ?? []).map((a) => a.toLowerCase());
  if (addresses.length) {
    if (!canManage(by)) return { error: REPORT_REFUSE.addressManager };
    const bad = addresses.find((a) => !EMAIL.test(a) || a.length > 254);
    if (bad) return { error: REPORT_REFUSE.address(bad) };
    for (const a of new Set(addresses)) {
      const d = addressDigest(a);
      const before = had.find((r) => r.kind === "address" && r.addressDigest === d);
      if (before && !before.removedAt) continue;
      // An address that asked to stop: never through a tool (a person's own assistant included); a person on the screen
      // only once they have been told.
      if (before?.removedHow === "unsubscribe" && (madeByTool(by, via) || !flag(input.add_stopped))) return { error: REPORT_REFUSE.stopped(a) };
      out.push({ id: before?.id ?? newId("rrr"), reportId, kind: "address", address: a, addressDigest: d, addedBy: by.id });
    }
  }
  const dests = list(input.destination_ids) ?? [];
  if (dests.length) {
    const found = new Set((await dbx.select({ id: destinations.id }).from(destinations).where(inArray(destinations.id, dests))).map((d) => d.id));
    const missing = dests.find((d) => !found.has(d));
    if (missing) return { error: REPORT_REFUSE.destination(missing) };
    for (const d of new Set(dests)) {
      const before = had.find((r) => r.kind === "destination" && r.destinationId === d);
      if (before && !before.removedAt) continue;
      out.push({ id: before?.id ?? newId("rrr"), reportId, kind: "destination", destinationId: d, addedBy: by.id });
    }
  }
  const live = had.filter((r) => !r.removedAt);
  if (live.length + out.length > REPORT_LIMITS.recipients) return { error: REPORT_REFUSE.tooMany };
  if (live.filter((r) => r.kind === "address").length + out.filter((r) => r.kind === "address").length > REPORT_LIMITS.addresses) return { error: REPORT_REFUSE.addresses };
  return out;
}

/** A channel can carry the report even when email is off. Recheck on release and resume too. */
export async function deliveryProblem(db: DbOrTx, shape: Shape, recipients: readonly Pick<typeof resultsReportRecipients.$inferInsert, "kind" | "destinationId">[]): Promise<Refused | null> {
  const ids = recipients.flatMap((r) => r.destinationId ? [r.destinationId] : []);
  if (ids.length) {
    const [active] = await db.select({ id: destinations.id }).from(destinations)
      .where(and(inArray(destinations.id, ids), eq(destinations.state, "on"))).limit(1);
    if (active) return null;
  }
  if (!recipients.length) return { error: REPORT_REFUSE.recipients };
  if (!recipients.some((r) => r.kind !== "destination")) return { error: REPORT_REFUSE.noChannel };
  const chosen = shape.senderId ? await senderOf(db, shape.senderId) : null;
  const sender = chosen && !chosen.archivedAt ? chosen : await defaultSender(db);
  if (!(await deliveryAvailable(db, sender?.email))) return { error: REPORT_REFUSE.noMail };
  if (!sender) return { error: REPORT_REFUSE.noSender };
  return null;
}

/** Write recipients: a stop link each (not a channel), pending when they wait for a person; an address back from a stop takes its row again. */
async function writeRecipients(tx: DbOrTx, rows: ReadonlyArray<typeof resultsReportRecipients.$inferInsert>, pending: boolean, now: Date): Promise<void> {
  for (const r of rows) {
    const stop = r.kind === "destination" ? null : newStop(r.id!);
    const values = { ...r, pending, addedAt: now, removedAt: null, removedHow: null, stopDigest: stop?.stopDigest ?? null, stopSealed: stop?.stopSealed ?? null };
    await tx.insert(resultsReportRecipients).values(values).onConflictDoUpdate({ target: resultsReportRecipients.id, set: values });
  }
}

/**
 * Whether a person decides a mail: a manager for one with revenue, a saved report over revenue or ads, or an outside
 * address; anyone who can use Growth otherwise; never an agent.
 */
export function decidesReport(by: User, s: Pick<ReportRow, "sections"> & { parts?: ReportRow["parts"] }, recipients: ReadonlyArray<Pick<RecipientRow, "kind" | "removedAt">>): boolean {
  if (by.kind === "agent") return false;
  const outside = recipients.some((r) => r.kind === "address" && !r.removedAt);
  return (!s.sections.includes("revenue") && !partsNeedManager(s.parts) && !outside) || canManage(by);
}

/** Whether a change sends more than before: a section, a saved report or a recipient added, a report changed, or another site, sender or link, or the fold off. */
function widens(was: Shape, now: Shape, added: number): boolean {
  const more = (a: readonly string[], b: readonly string[]) => b.some((x) => !a.includes(x));
  return (
    added > 0 ||
    more(was.sections, now.sections) ||
    more(was.reportIds, now.reportIds) ||
    Object.entries(now.parts).some(([id, p]) => was.parts[id]?.fp !== p.fp) ||
    was.siteId !== now.siteId ||
    (now.senderId !== was.senderId && now.senderId !== null) ||
    (now.shareId !== was.shareId && now.shareId !== null) ||
    (was.foldSmall && !now.foldSmall)
  );
}

/** Whether a change moves when the mail goes: how often, the weekday or the hour. */
const moved = (was: Pick<Shape, "frequency" | "weekday" | "hour">, now: Pick<Shape, "frequency" | "weekday" | "hour">): boolean => was.frequency !== now.frequency || was.weekday !== now.weekday || was.hour !== now.hour;

const timeZoneNow = async (dbx: DbOrTx) => {
  const tz = (await dealsState(dbx)).timeZone;
  return tz && isZone(tz) ? tz : "UTC";
};

const hrefOf = (id: string): string => `/results/reports/mails/${id}`;

/** A results email, or more of one, waits for a person: the people who can manage Growth hear it. */
const tellAsked = (tx: DbOrTx, by: User, r: Pick<ReportRow, "id" | "name">, note: string): Promise<void> =>
  tellManagers(tx, { topic: "asks", tone: "accent", title: `${by.name || "An assistant"} asks to email results: ${r.name}`, body: note || "Nobody is sent it until a person releases it.", href: hrefOf(r.id), groupKey: `results-report:${r.id}:ask` });

/** Make a mail: on at once for a person; waiting for a person when a tool asks while the hold is on. */
export async function createReport(db: Db, by: User, input: ReportInput, via: Via, now = new Date()): Promise<Refused | ReportRow> {
  return db.transaction(async (tx) => {
    const shape = await readShape(tx, by, input, null);
    if ("error" in shape) return shape;
    if (shape.sections.includes("revenue") && !canManage(by)) return { error: REPORT_REFUSE.decide };
    if (partsNeedManager(shape.parts) && !canManage(by)) return { error: RIDE_REFUSE.rideManager };
    const note = typeof input.note === "string" ? input.note.trim() : "";
    if (note.length > REPORT_LIMITS.note) return { error: REPORT_REFUSE.note };
    const id = newId("rrp");
    const recipients = await readRecipients(tx, by, input, [], id, via);
    if ("error" in recipients) return recipients;
    if (!recipients.length) return { error: REPORT_REFUSE.recipients };
    const problem = await deliveryProblem(tx, shape, recipients);
    if (problem) return problem;
    const timeZone = await timeZoneNow(tx);
    const ask = await mustAsk(tx, by, via);
    const fingerprint = reportFingerprint(shape, recipients as never);
    const [row] = await tx
      .insert(resultsReports)
      .values({
        id,
        ...shape,
        timeZone,
        state: ask ? "waiting" : "on",
        fingerprint,
        nextAt: ask ? null : nextSendAt({ ...shape, timeZone }, now),
        // A tool's mail starts while the hold is off, yet no person released it: its reports ride once a person's Save does (M7).
        ...(ask ? { askedBy: by.id, askedAt: now, askNote: note || null } : { releasedFingerprint: fingerprint, releasedBy: madeByTool(by, via) ? null : by.id, releasedAt: now }),
        createdBy: by.id,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await writeRecipients(tx, recipients, false, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: ask ? "report.asked" : "report.created", targetType: "results_report", targetId: id });
    if (ask) await tellAsked(tx, by, row!, note);
    return row!;
  });
}

/**
 * Change a mail. A person's change applies, and releases a mail that waited when they may decide it. A tool's
 * narrowing applies at once; while the hold is on, a tool's widening of a live mail waits beside it (`asked_change`,
 * its new recipients pending) while the mail keeps sending what was released.
 */
export async function updateReport(db: Db, by: User, id: string, input: ReportInput, via: Via, now = new Date()): Promise<Refused | ReportRow> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(resultsReports).where(eq(resultsReports.id, id)).for("update").limit(1);
    if (!row) return { error: REPORT_REFUSE.notFound(id) };
    if (row.state === "archived") return { error: REPORT_REFUSE.archived };
    const tool = madeByTool(by, via);
    const had = await liveRecipients(tx, id);
    const everyRow = await tx.select().from(resultsReportRecipients).where(eq(resultsReportRecipients.reportId, id));
    const shape = await readShape(tx, by, input, tool ? asked(row) : row);
    if ("error" in shape) return shape;
    if (shape.sections.includes("revenue") && !row.sections.includes("revenue") && !canManage(by)) return { error: REPORT_REFUSE.decide };
    if (addsManagerPart(row.parts, shape.parts) && !canManage(by)) return { error: RIDE_REFUSE.rideManager };
    const note = typeof input.note === "string" ? input.note.trim() : "";
    if (note.length > REPORT_LIMITS.note) return { error: REPORT_REFUSE.note };
    const added = await readRecipients(tx, by, input, everyRow, id, via);
    if ("error" in added) return added;
    // Adding to a mail that holds revenue (a section or a saved report over revenue or ads) or goes to outside
    // addresses (before or after) is a manager's act.
    const wider = widens(row, shape, added.length);
    const guarded =
      row.sections.includes("revenue") || shape.sections.includes("revenue") || partsNeedManager(row.parts) || partsNeedManager(shape.parts) || [...had, ...added].some((r) => r.kind === "address");
    if (wider && guarded && !canManage(by)) return { error: REPORT_REFUSE.widen };
    const newSubject = shape.name !== row.name || shape.name !== asked(row).name;
    const ask = (wider || newSubject) && (await mustAsk(tx, by, via));
    const all = [...had, ...added] as Array<Pick<RecipientRow, "kind" | "userId" | "addressDigest" | "destinationId">>;
    if (wider || (!tool && row.state === "waiting")) {
      const problem = await deliveryProblem(tx, shape, ask || tool ? all : [...had.filter((r) => !r.pending), ...added]);
      if (problem) return problem;
    }
    let set: Partial<typeof resultsReports.$inferInsert>;
    if (ask && (row.state === "on" || row.state === "paused")) {
      await writeRecipients(tx, added, true, now);
      set = { askedChange: changeOf(shape), fingerprint: reportFingerprint(shape, all), askedBy: by.id, askedAt: now, askNote: note || null, sentBackNote: null };
    } else {
      const kept = tool ? had : had.filter((r) => !r.pending);
      // A tool never releases a waiting mail, whoever's it is: only a person's own Save does. A live or paused mail is
      // released again as it now is only when a person released it before: a paused mail nobody released (a row from
      // before the pause rule) stays unreleased whatever is renamed (N11).
      const releases = !ask && (row.state !== "waiting" ? row.releasedFingerprint !== null : !tool && decidesReport(by, shape, [...kept, ...added] as never));
      // A Save that releases a waiting mail releases what its dialog showed: a change since (a tool's, made while the
      // dialog was open) is refused, so nobody releases what they never saw (L13).
      if (releases &&row.state === "waiting" && input.fingerprint !== row.fingerprint) return { error: REPORT_REFUSE.stale };
      // A person's save over a live mail with a tool's change waiting is theirs: the waiting recipients go.
      if (!tool) await tx.delete(resultsReportRecipients).where(and(eq(resultsReportRecipients.reportId, id), eq(resultsReportRecipients.pending, true)));
      await writeRecipients(tx, added, false, now);
      const fingerprint = reportFingerprint(shape, [...kept, ...added] as never);
      const state = row.state === "waiting" && releases ? "on" : row.state;
      set = {
        ...shape,
        askedChange: tool ? row.askedChange : null,
        fingerprint,
        state,
        // The next send moves only when it starts or its schedule changed: a rename never skips a send that is due.
        nextAt: state === "on" && (row.state !== "on" || moved(row, shape) || !row.nextAt) ? nextSendAt({ ...shape, timeZone: row.timeZone }, now) : row.nextAt,
        // Whose release the mail carries (its reports are answered with that person's rights) moves only to a person who
        // releases: their Save of a waiting mail, of an on or paused one they widen, or of one no person released. A
        // narrowing, anyone's, and a tool's change keep the person and the moment: a tool is never the releaser (M7).
        ...(releases ? { releasedFingerprint: fingerprint, ...(!tool && (row.state === "waiting" || wider || !row.releasedBy) ? { releasedBy: by.id, releasedAt: now } : {}) } : { askedBy: by.id, askedAt: now, askNote: note || row.askNote }),
      };
    }
    const [saved] = await tx.update(resultsReports).set({ ...set, updatedAt: now }).where(eq(resultsReports.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: ask ? "report.asked" : "report.changed", targetType: "results_report", targetId: id });
    if (ask) await tellAsked(tx, by, row, note);
    // A person's Save is read over the mail as released and drops what waited beside it: a report changed since its
    // release still waits for a person, asked again.
    return (await askMailChanged(tx, by, saved!, now)) ?? saved!;
  });
}

export const reportWaits = (r: Pick<ReportRow, "state" | "askedChange">, pending = false): boolean => r.state === "waiting" || r.askedChange !== null || pending;

async function lockWaiting(tx: DbOrTx, by: User, id: string): Promise<Refused | { row: ReportRow; recipients: RecipientRow[] }> {
  const [row] = await tx.select().from(resultsReports).where(eq(resultsReports.id, id)).for("update").limit(1);
  if (!row) return { error: REPORT_REFUSE.notFound(id) };
  if (by.kind === "agent") return { error: REPORT_REFUSE.agent };
  const recipients = await liveRecipients(tx, id);
  if (!reportWaits(row, recipients.some((r) => r.pending))) return { error: REPORT_REFUSE.notWaiting };
  if (!decidesReport(by, asked(row), recipients)) return { error: REPORT_REFUSE.decide };
  return { row, recipients };
}

/** Let a waiting mail start, or a live mail's waiting change apply, as the person read it. */
export async function releaseReport(db: Db, by: User, id: string, fingerprint: string, now = new Date()): Promise<Refused | ReportRow> {
  return db.transaction(async (tx) => {
    const locked = await lockWaiting(tx, by, id);
    if ("error" in locked) return locked;
    const { row } = locked;
    if (row.fingerprint !== fingerprint) return { error: REPORT_REFUSE.stale };
    const shape = asked(row);
    const problem = await deliveryProblem(tx, shape, locked.recipients);
    if (problem) return problem;
    await tx.update(resultsReportRecipients).set({ pending: false }).where(and(eq(resultsReportRecipients.reportId, id), eq(resultsReportRecipients.pending, true)));
    const state = row.state === "waiting" ? "on" : row.state;
    const [saved] = await tx
      .update(resultsReports)
      .set({
        ...(row.askedChange ?? {}),
        askedChange: null,
        state,
        // From the schedule released: a change that moved the day or hour moves the next send.
        nextAt: state === "on" ? (row.nextAt && !moved(row, shape) ? row.nextAt : nextSendAt({ ...shape, timeZone: row.timeZone }, now)) : row.nextAt,
        releasedFingerprint: row.fingerprint,
        releasedBy: by.id,
        releasedAt: now,
        updatedAt: now,
      })
      .where(eq(resultsReports.id, id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "report.released", targetType: "results_report", targetId: id });
    await tellPerson(tx, row.askedBy, { topic: "answers", tone: "success", title: `${by.name || "A person"} released your results email, ${saved!.name}`, href: hrefOf(id), groupKey: `results-report:${id}:answer` }, by.id);
    return saved!;
  });
}

/** Send it back with a reason: a mail that never started is archived; a live mail's waiting change goes, and it sends on as released. */
export async function sendBackReport(db: Db, by: User, id: string, reason: string, now = new Date()): Promise<Refused | ReportRow> {
  if (reason.trim().length > REPORT_LIMITS.note) return { error: REPORT_REFUSE.note };
  return db.transaction(async (tx) => {
    const locked = await lockWaiting(tx, by, id);
    if ("error" in locked) return locked;
    const { row } = locked;
    await tx.delete(resultsReportRecipients).where(and(eq(resultsReportRecipients.reportId, id), eq(resultsReportRecipients.pending, true)));
    const set: Partial<typeof resultsReports.$inferInsert> =
      row.state === "waiting"
        ? { state: "archived", archivedAt: now, nextAt: null, sentBackNote: reason.trim() || null }
        : { askedChange: null, fingerprint: row.releasedFingerprint ?? row.fingerprint, sentBackNote: reason.trim() || null };
    const [saved] = await tx.update(resultsReports).set({ ...set, updatedAt: now }).where(eq(resultsReports.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "report.sent_back", targetType: "results_report", targetId: id });
    await tellPerson(tx, row.askedBy, { topic: "answers", tone: "warning", title: `${by.name || "A person"} sent back your results email, ${row.name}`, body: reason.trim() || null, href: hrefOf(id), groupKey: `results-report:${id}:answer` }, by.id);
    return saved!;
  });
}

/**
 * Pause (never held) or resume (a person's only). A mail that waits for a person has not started, so a pause leaves
 * it waiting: a paused mail is one a person released.
 */
export async function pauseReport(db: Db, by: User, id: string, now = new Date()): Promise<Refused | ReportRow> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(resultsReports).where(eq(resultsReports.id, id)).for("update").limit(1);
    if (!row) return { error: REPORT_REFUSE.notFound(id) };
    if (row.state === "archived") return { error: REPORT_REFUSE.archived };
    if (row.state === "paused" || row.state === "waiting") return row;
    const [saved] = await tx.update(resultsReports).set({ state: "paused", nextAt: null, updatedAt: now }).where(eq(resultsReports.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "report.paused", targetType: "results_report", targetId: id });
    return saved!;
  });
}

export async function resumeReport(db: Db, by: User, id: string, via: Via, now = new Date()): Promise<Refused | ReportRow> {
  if (madeByTool(by, via)) return { error: REPORT_REFUSE.agent };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(resultsReports).where(eq(resultsReports.id, id)).for("update").limit(1);
    if (!row) return { error: REPORT_REFUSE.notFound(id) };
    if (row.state !== "paused") return { error: REPORT_REFUSE.notPaused };
    // Only what a person released goes out again, and only by a person who may decide it as it now stands.
    if (row.releasedFingerprint === null) return { error: REPORT_REFUSE.notReleased };
    const released = (await liveRecipients(tx, id)).filter((r) => !r.pending);
    if (!decidesReport(by, row, released)) return { error: REPORT_REFUSE.resume };
    const problem = await deliveryProblem(tx, row, released);
    if (problem) return problem;
    const [saved] = await tx.update(resultsReports).set({ state: "on", nextAt: nextSendAt(row, now), updatedAt: now }).where(eq(resultsReports.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "report.resumed", targetType: "results_report", targetId: id });
    return saved!;
  });
}

/** Archive (never held): it sends no more. */
export async function archiveReport(db: Db, by: User, id: string, now = new Date()): Promise<Refused | ReportRow> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(resultsReports).where(eq(resultsReports.id, id)).for("update").limit(1);
    if (!row) return { error: REPORT_REFUSE.notFound(id) };
    if (row.state === "archived") return row;
    const [saved] = await tx.update(resultsReports).set({ state: "archived", archivedAt: now, nextAt: null, askedChange: null, updatedAt: now }).where(eq(resultsReports.id, id)).returning();
    await tx.delete(resultsReportRecipients).where(and(eq(resultsReportRecipients.reportId, id), eq(resultsReportRecipients.pending, true)));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "report.archived", targetType: "results_report", targetId: id });
    return saved!;
  });
}

/** Take a recipient off (never held): a person themselves, or a manager or the mail's maker for anyone. */
export async function removeRecipient(db: Db, by: User, reportId: string, recipientId: string, now = new Date()): Promise<Refused | RecipientRow> {
  return db.transaction(async (tx) => {
    const [report] = await tx.select().from(resultsReports).where(eq(resultsReports.id, reportId)).for("update").limit(1);
    const [r] = await tx.select().from(resultsReportRecipients).where(and(eq(resultsReportRecipients.id, recipientId), eq(resultsReportRecipients.reportId, reportId))).limit(1);
    if (!r || !report) return { error: REPORT_REFUSE.notFound(reportId) };
    const self = r.kind === "member" && r.userId === by.id;
    if (!self && !canManage(by) && report.createdBy !== by.id) return { error: REPORT_REFUSE.decide };
    if (r.removedAt) return r;
    const [saved] = await tx
      .update(resultsReportRecipients)
      .set({ removedAt: now, removedHow: self ? "left" : canManage(by) ? "manager" : "person", pending: false })
      .where(eq(resultsReportRecipients.id, recipientId))
      .returning();
    const rest = (await liveRecipients(tx, reportId)) as Array<Pick<RecipientRow, "kind" | "userId" | "addressDigest" | "destinationId">>;
    // The released fingerprint names who it went to: taking one off narrows it, so it is released as it now is. A mail
    // nobody released stays unreleased: taking a recipient off never releases what is left.
    const fingerprint = reportFingerprint(asked(report), rest);
    const released = !report.askedChange && report.state !== "waiting" && report.releasedFingerprint !== null;
    await tx.update(resultsReports).set({ fingerprint, ...(released ? { releasedFingerprint: fingerprint } : {}), updatedAt: now }).where(eq(resultsReports.id, reportId));
    return saved!;
  });
}

async function mailPartsNow(dbx: DbOrTx, s: Pick<Shape, "reportIds" | "parts">): Promise<Record<string, RiderPart>> {
  const cur = await currentParts(dbx, s.reportIds);
  const out: Record<string, RiderPart> = {};
  for (const id of s.reportIds) {
    const r = cur.reports.get(id);
    if (r) out[id] = { fp: cur.fps.get(id)!, manager: rideOf(r).manager };
    else if (s.parts[id]) out[id] = s.parts[id]!;
  }
  return out;
}

/**
 * A saved report changed: every Results mail that carries it and is not archived goes back to a person. An on or
 * paused one keeps sending what was released, without the changed report, while the change waits beside it. Nothing
 * here releases.
 */
export async function mailRidersChanged(tx: DbOrTx, by: Pick<User, "id"> | null, ids: readonly string[], now = new Date()): Promise<number> {
  if (!ids.length) return 0;
  const list = sql.join(ids.map((id) => sql`${id}`), sql`, `);
  const rows = await tx
    .select()
    .from(resultsReports)
    .where(sql`${resultsReports.state} <> 'archived' AND (${resultsReports.reportIds} && ARRAY[${list}]::text[] OR ${resultsReports.parts} ?| ARRAY[${list}]::text[])`)
    .orderBy(asc(resultsReports.id))
    .for("update");
  let n = 0;
  for (const row of rows) if (await askMailChanged(tx, by, row, now)) n++;
  return n;
}

/** One mail's reports compared with what they are now: a report that changed waits for a person (as above), or null when none did. */
async function askMailChanged(tx: DbOrTx, by: Pick<User, "id"> | null, row: ReportRow, now: Date): Promise<ReportRow | null> {
  const cur = asked(row);
  const parts = await mailPartsNow(tx, cur);
  if (Object.keys(parts).length === Object.keys(cur.parts).length && Object.entries(parts).every(([id, p]) => cur.parts[id]?.fp === p.fp && cur.parts[id]?.manager === p.manager)) return null;
  const shape: Shape = {
    name: cur.name,
    siteId: cur.siteId,
    viewId: cur.viewId,
    sections: cur.sections,
    funnelIds: cur.funnelIds,
    foldSmall: cur.foldSmall,
    frequency: cur.frequency,
    weekday: cur.weekday,
    hour: cur.hour,
    senderId: cur.senderId,
    shareId: cur.shareId,
    reportIds: cur.reportIds,
    parts,
  };
  const fingerprint = reportFingerprint(shape, await liveRecipients(tx, row.id));
  const set: Partial<typeof resultsReports.$inferInsert> =
    row.state === "waiting" ? { parts, fingerprint } : { askedChange: changeOf(shape), fingerprint, askedBy: by?.id ?? null, askedAt: now, sentBackNote: null };
  const [saved] = await tx.update(resultsReports).set({ ...set, updatedAt: now }).where(eq(resultsReports.id, row.id)).returning();
  await writeAudit(tx, { actor: by ? { type: "user", id: by.id } : { type: "system" }, action: "report.asked", targetType: "results_report", targetId: row.id });
  if (row.state !== "waiting") await tellManagers(tx, { topic: "asks", tone: "accent", title: `A saved report in the results email ${row.name} changed`, body: "The email leaves that report out until a person releases the change.", href: hrefOf(row.id), groupKey: `results-report:${row.id}:ask` });
  return saved!;
}

export async function getReport(dbx: DbOrTx, id: string): Promise<ReportRow | null> {
  const [row] = await dbx.select().from(resultsReports).where(eq(resultsReports.id, id)).limit(1);
  return row ?? null;
}

export interface ReportView {
  report: ReportRow;
  recipients: Array<RecipientRow & { name: string | null; destinationName: string | null }>;
  askedByName: string | null;
  askedByAgent: boolean;
  lastSend: typeof resultsReportSends.$inferSelect | null;
}

export async function listReports(dbx: DbOrTx, opts: { waiting?: boolean; archived?: boolean } = {}): Promise<ReportView[]> {
  const rows = await dbx
    .select()
    .from(resultsReports)
    .where(opts.archived ? undefined : sql`${resultsReports.state} <> 'archived'`)
    .orderBy(desc(resultsReports.createdAt));
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const [recipients, sends, askers] = await Promise.all([
    dbx
      .select({ r: resultsReportRecipients, name: users.name, dest: destinations.name })
      .from(resultsReportRecipients)
      .leftJoin(users, eq(users.id, resultsReportRecipients.userId))
      .leftJoin(destinations, eq(destinations.id, resultsReportRecipients.destinationId))
      .where(and(inArray(resultsReportRecipients.reportId, ids), isNull(resultsReportRecipients.removedAt)))
      .orderBy(asc(resultsReportRecipients.addedAt)),
    dbx.select().from(resultsReportSends).where(inArray(resultsReportSends.reportId, ids)).orderBy(desc(resultsReportSends.at)),
    dbx.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(inArray(users.id, rows.map((r) => r.askedBy).filter((x): x is string => !!x).concat(["-"]))),
  ]);
  const views = rows.map((report) => {
    const asker = askers.find((a) => a.id === report.askedBy);
    return {
      report,
      recipients: recipients.filter((x) => x.r.reportId === report.id).map((x) => ({ ...x.r, name: x.name, destinationName: x.dest })),
      askedByName: asker?.name ?? null,
      askedByAgent: asker?.kind === "agent",
      lastSend: sends.find((s) => s.reportId === report.id) ?? null,
    };
  });
  if (!opts.waiting) return views;
  return views.filter((v) => reportWaits(v.report, v.recipients.some((r) => r.pending))).sort((a, b) => (a.report.askedAt?.getTime() ?? 0) - (b.report.askedAt?.getTime() ?? 0));
}

export const reportSends = (dbx: DbOrTx, id: string, limit = 10) => dbx.select().from(resultsReportSends).where(eq(resultsReportSends.reportId, id)).orderBy(desc(resultsReportSends.at)).limit(limit);

/** "t•••@harbourgroup.com". */
export const maskAddress = (a: string | null): string => {
  if (!a) return "an address that asked to stop";
  const [local, domain] = a.split("@");
  return `${local!.slice(0, 1)}•••@${domain}`;
};
