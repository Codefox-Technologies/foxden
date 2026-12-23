import { randomBytes } from "node:crypto";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { contactActivity, contacts, pointAwards, scoreModels, scoreObjections, users } from "@/lib/db/schema";
import { activityWords } from "./activity/history";
import { recompute } from "./engine";
import { faded, scoreAt, type Award } from "./fade";
import { liveModel, scoringOn } from "./live";
import { POINTS_LIMITS, type Threshold } from "./model";
import { namesOf } from "./names";
import { PEOPLE_REFUSE } from "./words";
import { madeByTool, type Via } from "@/lib/outward/hold";
import { keepErasedNoes } from "@/lib/audience/erased-noes";

/** A person's objection to being scored deletes their points and scores, is never held, and only they lift it. */

const DAY = 86_400_000;

export interface ContactScore {
  on: boolean;
  value: number;
  band: Threshold | null;
  bandSince: Date | null;
  groups: Array<{ id: string; name: string; value: number }>;
  topInterest: { id: string; name: string } | null;
  objection: { at: Date; how: "person" | "manager" } | null;
  version: number | null;
}

export async function contactScore(dbx: DbOrTx, contactId: string): Promise<ContactScore> {
  const [live, rows, [objection]] = await Promise.all([
    liveModel(dbx),
    dbx.execute<{ score_key: string; value: string; band: string | null; band_since: Date | null }>(sql`SELECT score_key, value::text AS value, band, band_since FROM contact_scores WHERE contact_id = ${contactId}`),
    dbx.select({ at: scoreObjections.at, how: scoreObjections.how }).from(scoreObjections).where(eq(scoreObjections.contactId, contactId)).limit(1),
  ]);
  const main = [...rows].find((r) => r.score_key === "main");
  const value = Math.round(Number(main?.value ?? 0));
  const model = live?.model;
  const groups = (model?.groups ?? []).map((g) => ({ id: g.id, name: g.name, value: Math.round(Number([...rows].find((r) => r.score_key === g.id)?.value ?? 0)) }));
  const top = [...groups].sort((a, b) => b.value - a.value)[0];
  return {
    on: scoringOn(live),
    value,
    band: model ? (model.thresholds.find((t) => t.id === main?.band) ?? null) : null,
    bandSince: main?.band_since ? new Date(main.band_since) : null,
    groups,
    topInterest: top && top.value >= 1 ? { id: top.id, name: top.name } : null,
    objection: objection ?? null,
    version: live?.version ?? null,
  };
}

export interface LedgerLine {
  id: number;
  at: Date;
  /** The rule's name in the version that gave it, or null for points added by hand. */
  rule: string | null;
  what: string;
  points: number;
  worthNow: number;
  version: number;
  by: string | null;
  reason: string | null;
  groupId: string | null;
}

export async function scoreLedger(dbx: DbOrTx, contactId: string, opts: { before?: number | null; limit?: number; now?: Date } = {}): Promise<{ lines: LedgerLine[]; more: boolean }> {
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? 50)), 500);
  const now = (opts.now ?? new Date()).getTime();
  const rows = await dbx
    .select({ award: pointAwards, activity: contactActivity, by: users.name })
    .from(pointAwards)
    .innerJoin(contactActivity, eq(contactActivity.id, pointAwards.activityId))
    .leftJoin(users, eq(users.id, pointAwards.byUser))
    .where(and(eq(pointAwards.contactId, contactId), opts.before ? lt(pointAwards.id, opts.before) : undefined))
    .orderBy(desc(pointAwards.at), desc(pointAwards.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const live = await liveModel(dbx);
  const versions = [...new Set(page.map((r) => r.award.modelVersion))];
  const models = versions.length ? await dbx.select({ version: scoreModels.version, model: scoreModels.model }).from(scoreModels).where(inArray(scoreModels.version, versions)) : [];
  const ruleName = new Map(models.flatMap((m) => m.model.rules.map((r) => [`${m.version}|${r.id}`, r.name] as const)));
  const refs: Record<string, string[]> = {};
  for (const r of page) {
    const k = r.activity.kind === "form_answer" ? (r.activity.guideRequestId ? "guide" : "form") : ({ email_open: "campaign", email_click: "campaign", signup: "form", guide: "guide", survey_answer: "survey", unsubscribed: "topic", page_view: "site", site_event: "site" } as Record<string, string>)[r.activity.kind];
    if (k && r.activity.objectId) (refs[k] ??= []).push(r.activity.objectId);
  }
  const names = await namesOf(dbx, refs);
  const half = live?.model.half_life_days ?? null;
  return {
    lines: page.map((r) => ({
      id: r.award.id,
      at: r.award.at,
      rule: r.award.ruleId ? (ruleName.get(`${r.award.modelVersion}|${r.award.ruleId}`) ?? "A rule since removed") : null,
      what: r.activity.kind === "points" ? "Points added by hand" : activityWords(r.activity, names),
      points: r.award.points,
      worthNow: Math.round(faded(r.award.points, now - r.award.at.getTime(), half) * 10) / 10,
      version: r.award.modelVersion,
      by: r.award.byUser ? (r.by ?? "Someone") : null,
      reason: r.activity.kind === "points" ? r.activity.value : null,
      groupId: r.award.groupId,
    })),
    more: rows.length > limit,
  };
}

export async function topPoints(dbx: DbOrTx, contactId: string, now: Date = new Date()): Promise<LedgerLine[]> {
  const { lines } = await scoreLedger(dbx, contactId, { limit: 500, now });
  return [...lines].sort((a, b) => Math.abs(b.worthNow) - Math.abs(a.worthNow) || b.at.getTime() - a.at.getTime()).slice(0, 5);
}

export async function scoreTrend(dbx: DbOrTx, contactId: string, days: number, now: Date = new Date()): Promise<Array<{ day: string; value: number }>> {
  const live = await liveModel(dbx);
  if (!live) return [];
  const rows = await dbx.execute<{ points: number; ms: string }>(sql`SELECT points, (extract(epoch FROM at) * 1000)::bigint::text AS ms FROM point_awards WHERE contact_id = ${contactId} ORDER BY at, id`);
  const awards: Award[] = [...rows].map((r) => ({ points: Number(r.points), at: Number(r.ms) }));
  const out: Array<{ day: string; value: number }> = [];
  for (let d = days - 1; d >= 0; d--) {
    const end = now.getTime() - d * DAY;
    out.push({ day: new Date(end).toISOString().slice(0, 10), value: Math.round(scoreAt(awards.filter((a) => a.at <= end), live.model, end)) });
  }
  return out;
}

/** Points a tool adds are a tool's change: a live journey holds whoever they bring in while the hold is on. */
export async function addScorePoints(db: Db, by: User, input: { contactId: unknown; points: unknown; reason: unknown; groupId?: unknown }, via: Via): Promise<Refused | { awardId: number; score: number }> {
  const contactId = typeof input.contactId === "string" ? input.contactId : "";
  const points = typeof input.points === "number" ? input.points : typeof input.points === "string" && /^-?\d+$/.test(input.points.trim()) ? Number(input.points.trim()) : NaN;
  if (!Number.isInteger(points) || points === 0 || Math.abs(points) > POINTS_LIMITS.points) return { error: PEOPLE_REFUSE.points };
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason || [...reason].length > POINTS_LIMITS.reason) return { error: PEOPLE_REFUSE.reason };
  const groupId = typeof input.groupId === "string" && input.groupId ? input.groupId : null;
  return db.transaction(async (tx): Promise<Refused | { awardId: number; score: number }> => {
    // The scoring lock before the person's row, as every writer of points takes them: a pass working on the same person
    // never reads the same old band and doubles a crossing.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('growth.scoring'))`);
    const live = await liveModel(tx);
    if (!scoringOn(live)) return { error: PEOPLE_REFUSE.off };
    if (groupId && !live!.model.groups.some((g) => g.id === groupId)) return { error: PEOPLE_REFUSE.group };
    const [contact] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, contactId)).for("update").limit(1);
    if (!contact) return { error: PEOPLE_REFUSE.noContact };
    const [objected] = await tx.select({ at: scoreObjections.at }).from(scoreObjections).where(eq(scoreObjections.contactId, contactId)).limit(1);
    if (objected) return { error: PEOPLE_REFUSE.objected };
    const now = new Date();
    const [activity] = await tx
      .insert(contactActivity)
      .values({ contactId, kind: "points", at: now, seenAt: now, live: true, value: reason, detail: { by: by.id, points }, origin: `pt:${randomBytes(12).toString("base64url")}` })
      .returning({ id: contactActivity.id });
    const [award] = await tx
      .insert(pointAwards)
      .values({ contactId, activityId: activity!.id, modelVersion: live!.version, ruleId: null, every: null, objectKey: null, groupId, points, at: now, day: now.toISOString().slice(0, 10), byUser: by.id })
      .returning({ id: pointAwards.id });
    const byTool = madeByTool(by, via);
    // Written first: a condition on the score and the crossing below both read whose the contact's latest change is.
    await tx.update(contacts).set({ changedByTool: byTool }).where(eq(contacts.id, contactId));
    await recompute(tx, [contactId], live!.model, live!.version, now, () => false, byTool);
    await (await import("./journeys")).wakeWaiting(tx, [contactId]);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "scoring.points_added", targetType: "contact", targetId: contactId, meta: { contact_id: contactId, points } });
    const [row] = await tx.execute<{ value: string }>(sql`SELECT value::text AS value FROM contact_scores WHERE contact_id = ${contactId} AND score_key = 'main'`);
    return { awardId: award!.id, score: Math.round(Number(row?.value ?? 0)) };
  });
}

/**
 * A person asked not to be scored (GDPR Article 21): by them on their preferences page (`by` null), or recorded by a
 * manager. Never held. Their activity stays.
 */
export async function stopScoring(db: Db, by: User | null, contactId: string, how: "person" | "manager"): Promise<Refused | { stopped: true; changed: boolean }> {
  if (how === "manager" && (!by || !canManage(by))) return { error: PEOPLE_REFUSE.manage };
  return db.transaction(async (tx): Promise<Refused | { stopped: true; changed: boolean }> => {
    const [contact] = await tx.select({ id: contacts.id, fennec: contacts.fennecContactId }).from(contacts).where(eq(contacts.id, contactId)).for("update").limit(1);
    if (!contact) return { error: PEOPLE_REFUSE.noContact };
    const made = await tx.insert(scoreObjections).values({ contactId, how, by: by?.id ?? null }).onConflictDoNothing().returning({ at: scoreObjections.at });
    if (!made.length) return { stopped: true, changed: false };
    // Their manual points' activity goes (its awards with it), then every other point, then the scores.
    await tx.execute(sql`DELETE FROM contact_activity WHERE contact_id = ${contactId} AND kind = 'points'`);
    await tx.execute(sql`DELETE FROM point_awards WHERE contact_id = ${contactId}`);
    await tx.execute(sql`DELETE FROM contact_scores WHERE contact_id = ${contactId}`);
    await tx.execute(sql`DELETE FROM score_dirty WHERE contact_id = ${contactId}`);
    // A journey's scan never reads a crossing for a person who said no.
    await tx.execute(sql`DELETE FROM score_crossings WHERE contact_id = ${contactId}`);
    if (contact.fennec) await queueFennecClear(tx, contact.fennec);
    await writeAudit(tx, { actor: by ? { type: "user", id: by.id } : { type: "system" }, action: "scoring.stopped", targetType: "contact", targetId: contactId, meta: { contact_id: contactId, how } });
    return { stopped: true, changed: true };
  });
}

/** The person's alone, from their preferences page: a manager is refused. */
export async function scoreAgain(db: Db, by: User | null, contactId: string): Promise<Refused | { changed: boolean }> {
  if (by) return { error: PEOPLE_REFUSE.onlyThem };
  return db.transaction(async (tx) => {
    const gone = await tx.delete(scoreObjections).where(eq(scoreObjections.contactId, contactId)).returning({ at: scoreObjections.at });
    if (gone.length) await writeAudit(tx, { actor: { type: "system" }, action: "scoring.started_again", targetType: "contact", targetId: contactId, meta: { contact_id: contactId } });
    return { changed: gone.length > 0 };
  });
}

export interface ScoredContact {
  contactId: string;
  name: string;
  email: string;
  score: number;
  band: string | null;
  lastActivityAt: Date | null;
}

export async function scoredContacts(
  dbx: DbOrTx,
  opts: { scoreKey?: string; thresholdId?: string | null; heatingUpDays?: number | null; limit?: number; after?: string | null } = {},
): Promise<{ rows: ScoredContact[]; next: string | null }> {
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? 50)), 200);
  const key = opts.scoreKey ?? "main";
  const [value, id] = (opts.after ?? "").split("|");
  const after = opts.after && value && id && /^-?\d+(\.\d+)?$/.test(value) ? sql`AND (s.value, s.contact_id) < (${value}::numeric, ${id})` : sql``;
  const band = opts.thresholdId ? sql`AND s.band = ${opts.thresholdId}` : sql``;
  const heating = opts.heatingUpDays ? sql`AND EXISTS (SELECT 1 FROM point_awards p WHERE p.contact_id = s.contact_id AND p.at >= now() - make_interval(days => ${opts.heatingUpDays}))` : sql``;
  const rows = await dbx.execute<{ contact_id: string; first_name: string | null; last_name: string | null; email: string; value: string; band: string | null; last_at: Date | null }>(sql`
    SELECT s.contact_id, c.first_name, c.last_name, c.email, s.value::text AS value, s.band,
      (SELECT max(a.at) FROM contact_activity a WHERE a.contact_id = s.contact_id) AS last_at
    FROM contact_scores s JOIN contacts c ON c.id = s.contact_id
    WHERE s.score_key = ${key} AND c.archived_at IS NULL ${band} ${heating} ${after}
    ORDER BY s.value DESC, s.contact_id DESC LIMIT ${limit + 1}`);
  const list = [...rows];
  const page = list.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: page.map((r) => ({ contactId: r.contact_id, name: [r.first_name, r.last_name].filter(Boolean).join(" ") || r.email, email: r.email, score: Math.round(Number(r.value)), band: r.band, lastActivityAt: r.last_at ? new Date(r.last_at) : null })),
    next: list.length > limit && last ? `${last.value}|${last.contact_id}` : null,
  };
}

/** A person's objection, or null. */
export async function scoringStopped(dbx: DbOrTx, contactId: string): Promise<{ at: Date; how: "person" | "manager" } | null> {
  const [row] = await dbx.select({ at: scoreObjections.at, how: scoreObjections.how }).from(scoreObjections).where(eq(scoreObjections.contactId, contactId)).limit(1);
  return row ?? null;
}

export async function queueFennecClear(dbx: DbOrTx, fennecContactId: string): Promise<void> {
  await dbx.execute(sql`INSERT INTO fennec_score_clears (fennec_contact_id) VALUES (${fennecContactId}) ON CONFLICT (fennec_contact_id) DO UPDATE SET queued_at = now()`);
}

/** Whether or not a score row is left here: one may have gone to nothing after it was sent. */
export async function beforeErase(dbx: DbOrTx, contactId: string): Promise<void> {
  const [row] = await dbx.execute<{ fennec: string | null; email: string; stopped: boolean }>(sql`
    SELECT c.fennec_contact_id AS fennec, c.normalized_email AS email, EXISTS (SELECT 1 FROM score_objections o WHERE o.contact_id = c.id) AS stopped
    FROM contacts c WHERE c.id = ${contactId}`);
  if (!row) return;
  if (row.fennec) await queueFennecClear(dbx, row.fennec);
  // Their no to being scored stays at their address, keyed as their other noes are.
  if (row.stopped) await keepErasedNoes(dbx, row.email, { adsNo: false, joinsStopped: false, scoreStopped: true });
}
