import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { scopeOf, segmentScope } from "@/lib/audience/rules/scope";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import {
  adAccounts,
  adAudienceDestinations,
  adAudiences,
  adConnections,
  segments,
  users,
  type AdAccountPlatform,
  type AdsRule,
  type AudienceKind,
  type AudienceState,
  type ReleasedAudience,
} from "@/lib/db/schema";
// Paid's own word for where an audience is synced; the schema index's `DestinationState` is the destinations table's.
import type { DestinationState } from "@/lib/db/schema/paid";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { fingerprintOf, releasable } from "./fingerprint";
import { FREE_MAIL } from "./freemail";
import { ADS_JOINS, adsReach, adsWhyNot, type AdsReach, liveReach, reachOf, stricterReach } from "./permission";
import { LIMITS, PLATFORM_ORDER } from "./platforms/limits";
import { AUDIENCE_REFUSE } from "./words";

/** Anyone who can use Growth drafts an audience, an agent too: a draft sends nothing. */

type AudienceRow = typeof adAudiences.$inferSelect;
export const NAME_MAX = 120;

export interface AudiencePreview {
  /** The rule the counts are read under (a live audience's released rule, made stricter by any narrowing since). */
  rule: AdsRule;
  inSegment: number;
  willSend: number;
  notAsked: number;
  saidNo: number;
  doNotMail: number;
  noAddress: number;
  archived: number;
  /** A widened rule, in the EEA, the UK or Switzerland, left out without a yes by the workspace's setting. */
  region: number;
  notNamedFor: Partial<Record<AdAccountPlatform, number>>;
  /** People the rule allows who were not asked, left out of a platform that takes only a yes (Microsoft), per platform. */
  yesOnlyFor: Partial<Record<AdAccountPlatform, number>>;
  /** People a tool changed, held for a person (a live audience's). */
  heldForPerson: number;
  /** An address no platform takes. */
  unusable: number;
  /** For a company audience: distinct companies by email domain, and people with a personal address (no company). */
  companies: { companies: number; personal: number } | null;
}

/** An address a platform can hash and match: one `@`, a dot in its domain, no space. */
const USABLE = sql`c.normalized_email ~ '^[^@[:space:]]+@[^@[:space:]]+\\.[^@[:space:]]+$'`;

export function releasedScope(r: ReleasedAudience): SQL | Refused {
  return scopeOf({ id: r.segment.id, kind: r.segment.kind, rules: r.segment.rules ?? { match: "all", rules: [] } });
}

async function platformsOf(dbx: DbOrTx, accountIds: readonly string[]): Promise<AdAccountPlatform[]> {
  if (!accountIds.length) return [];
  const rows = await dbx.selectDistinct({ platform: adAccounts.platform }).from(adAccounts).where(and(inArray(adAccounts.id, [...accountIds]), ne(adAccounts.state, "removed")));
  return PLATFORM_ORDER.filter((p) => rows.some((r) => r.platform === p));
}

/**
 * Counts only, through the same rule every sync reads (`adsWhyNot`), so the story card, the start dialog and
 * `preview_ad_audience` cannot disagree.
 */
export async function previewAudience(
  dbx: DbOrTx,
  input: { segmentId?: string; released?: ReleasedAudience; kind: AudienceKind; accountIds: readonly string[]; audienceId?: string | null },
): Promise<Refused | AudiencePreview> {
  let where: SQL;
  let reach: AdsReach;
  if (input.released) {
    const scoped = releasedScope(input.released);
    if ("error" in scoped) return scoped;
    where = scoped;
    // A stricter rule than the one released applies at once (narrowing is never held); a wider one waits for a release.
    reach = await liveReach(dbx, input.released);
  } else {
    const scoped = await segmentScope(dbx, input.segmentId ?? "");
    if ("error" in scoped) return scoped;
    where = scoped.where;
    reach = await adsReach(dbx, "audiences");
  }
  const platforms = await platformsOf(dbx, input.accountIds);
  const whys = platforms.map((p) => sql`${adsWhyNot(reach, p)} AS ${sql.identifier(`why_${p}`)}`);
  const sendable = platforms.length ? sql.join(platforms.map((p) => sql`${sql.identifier(`why_${p}`)} IS NULL`), sql` OR `) : sql`why IS NULL`;
  const held = input.audienceId ? sql`EXISTS (SELECT 1 FROM ad_audience_held h WHERE h.audience_id = ${input.audienceId} AND h.contact_id = c.id AND h.let_in_at IS NULL)` : sql`false`;
  const domain = sql`split_part(normalized_email, '@', 2)`;
  const ok = sql`usable AND NOT held AND (${sendable})`;
  const [row] = (await dbx.execute(sql`
    WITH s AS (
      SELECT c.id, c.normalized_email, ${adsWhyNot(reach, null)} AS why, ${USABLE} AS usable, ${held} AS held
        ${whys.length ? sql`, ${sql.join(whys, sql`, `)}` : sql``}
      FROM contacts c ${ADS_JOINS} WHERE ${where}
    )
    SELECT count(*)::int AS in_segment,
      count(*) FILTER (WHERE why = 'not_asked')::int AS not_asked,
      count(*) FILTER (WHERE why = 'said_no')::int AS said_no,
      count(*) FILTER (WHERE why = 'do_not_mail')::int AS do_not_mail,
      count(*) FILTER (WHERE why = 'no_address')::int AS no_address,
      count(*) FILTER (WHERE why = 'archived')::int AS archived,
      count(*) FILTER (WHERE why = 'region')::int AS region,
      count(*) FILTER (WHERE why IS NULL AND NOT usable)::int AS unusable,
      count(*) FILTER (WHERE why IS NULL AND usable AND held)::int AS held,
      count(*) FILTER (WHERE ${ok})::int AS will_send,
      count(DISTINCT ${domain}) FILTER (WHERE ${ok} AND ${domain} NOT IN ${FREE_MAIL})::int AS companies,
      count(*) FILTER (WHERE ${ok} AND ${domain} IN ${FREE_MAIL})::int AS personal
      ${platforms.length ? sql`, ${sql.join(platforms.map((p) => sql`count(*) FILTER (WHERE ${sql.identifier(`why_${p}`)} = 'not_named' AND usable AND NOT held)::int AS ${sql.identifier(`not_named_${p}`)}`), sql`, `)}` : sql``}
      ${platforms.length ? sql`, ${sql.join(platforms.map((p) => sql`count(*) FILTER (WHERE why IS NULL AND ${sql.identifier(`why_${p}`)} = 'not_asked' AND usable AND NOT held)::int AS ${sql.identifier(`yes_only_${p}`)}`), sql`, `)}` : sql``}
    FROM s`)) as unknown as Array<Record<string, number>>;
  const r = row!;
  return {
    rule: reach.rule,
    inSegment: r.in_segment!,
    willSend: r.will_send!,
    notAsked: r.not_asked!,
    saidNo: r.said_no!,
    doNotMail: r.do_not_mail!,
    noAddress: r.no_address!,
    archived: r.archived!,
    region: r.region!,
    notNamedFor: Object.fromEntries(platforms.filter((p) => (r[`not_named_${p}`] ?? 0) > 0).map((p) => [p, r[`not_named_${p}`]!])),
    yesOnlyFor: Object.fromEntries(platforms.filter((p) => (r[`yes_only_${p}`] ?? 0) > 0).map((p) => [p, r[`yes_only_${p}`]!])),
    heldForPerson: r.held!,
    unusable: r.unusable!,
    companies: input.kind === "companies" ? { companies: r.companies!, personal: r.personal! } : null,
  };
}

export interface AccountChoice {
  id: string;
  platform: AdAccountPlatform;
  name: string;
  remoteId: string;
  practice: boolean;
  /** Why it cannot take an audience now, or null. */
  unavailable: string | null;
}

export async function audienceAccountChoices(dbx: DbOrTx): Promise<AccountChoice[]> {
  const rows = await dbx
    .select({ a: adAccounts, c: adConnections })
    .from(adAccounts)
    .innerJoin(adConnections, eq(adConnections.id, adAccounts.connectionId))
    .where(and(ne(adAccounts.state, "removed"), sql`'audiences' = ANY(${adAccounts.uses})`))
    .orderBy(asc(adAccounts.name));
  return rows
    .map(({ a, c }) => {
      const limits = LIMITS[a.platform];
      const unavailable =
        c.state !== "connected" ? "Needs reconnecting" : a.state === "needs_terms" ? limits.termsWords : a.state === "not_eligible" ? `${limits.company} does not let it use customer lists yet` : a.state === "broken" ? "Needs reconnecting" : null;
      return { id: a.id, platform: a.platform, name: a.name, remoteId: a.remoteId, practice: c.platform === "practice", unavailable };
    })
    .sort((x, y) => PLATFORM_ORDER.indexOf(x.platform) - PLATFORM_ORDER.indexOf(y.platform) || x.name.localeCompare(y.name));
}

/**
 * Zernio leaves out a person in a consent-required region (the EEA, the UK, Switzerland) without a granted consent.
 * Growth sends them under the default rule and counts them sent, so the line says so.
 */
export const REGION_NOTE = "a person in the EEA, the UK or Switzerland is added only with their own yes naming the platform: Zernio leaves out anyone else there before upload, though they count here as sent";

export const platformLine = (p: AdAccountPlatform, throughZernio = true): string => {
  const l = LIMITS[p];
  return [`${l.company}: matching takes ${l.matchWait}`, l.minMatched ? `at least ${l.minMatched} matched before it can be used` : null, l.listLifeWords, l.notes, throughZernio ? REGION_NOTE : null].filter(Boolean).join("; ") + ".";
};

export interface AudienceInput {
  name?: unknown;
  segmentId?: unknown;
  kind?: unknown;
  accountIds?: unknown;
  sendNames?: unknown;
}

interface Draft {
  name: string;
  segmentId: string;
  kind: AudienceKind;
  accountIds: string[];
  sendNames: boolean;
}

async function readDraft(dbx: DbOrTx, input: AudienceInput, base: Draft | null): Promise<Refused | Draft> {
  const segmentId = input.segmentId === undefined ? base?.segmentId : typeof input.segmentId === "string" ? input.segmentId.trim() : "";
  if (!segmentId) return { error: AUDIENCE_REFUSE.segment };
  const [seg] = await dbx.select({ id: segments.id, name: segments.name, archivedAt: segments.archivedAt }).from(segments).where(eq(segments.id, segmentId)).limit(1);
  if (!seg) return { error: AUDIENCE_REFUSE.noSegment };
  if (seg.archivedAt && segmentId !== base?.segmentId) return { error: AUDIENCE_REFUSE.segmentArchived(seg.name) };
  const kind = input.kind === undefined ? (base?.kind ?? "people") : input.kind;
  if (kind !== "people" && kind !== "companies") return { error: AUDIENCE_REFUSE.kind };
  const rawName = input.name === undefined ? (base?.name ?? seg.name) : typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
  const name = rawName || seg.name;
  if (name.length > NAME_MAX) return { error: AUDIENCE_REFUSE.name };
  const ids = input.accountIds === undefined ? (base?.accountIds ?? []) : Array.isArray(input.accountIds) ? [...new Set(input.accountIds.filter((x): x is string => typeof x === "string"))] : null;
  if (ids === null) return { error: AUDIENCE_REFUSE.accounts };
  const choices = await audienceAccountChoices(dbx);
  for (const id of ids) {
    const c = choices.find((x) => x.id === id);
    // A destination whose account was disconnected or stopped since stays named (its line says so); a new one must exist.
    if (!c && base?.accountIds.includes(id)) continue;
    if (!c) return { error: AUDIENCE_REFUSE.noAccount };
    // An account already a destination stays one (its line says what is wrong); a new one must be able to take it now.
    if (c.unavailable && !base?.accountIds.includes(id)) return { error: `${c.name} cannot take an audience now: ${c.unavailable}` };
    if (kind === "companies" && c.platform !== "linkedin") return { error: AUDIENCE_REFUSE.companiesLinkedIn };
  }
  // LinkedIn takes names beside the hashed address: on unless the draft says no.
  const sendNames = input.sendNames === undefined ? (base?.sendNames ?? true) : input.sendNames === true;
  if (input.sendNames !== undefined && typeof input.sendNames !== "boolean") return { error: AUDIENCE_REFUSE.sendNames };
  return { name, segmentId, kind, accountIds: ids, sendNames };
}

async function destinationIds(dbx: DbOrTx, audienceId: string): Promise<string[]> {
  const rows = await dbx.select({ id: adAudienceDestinations.accountId }).from(adAudienceDestinations).where(and(eq(adAudienceDestinations.audienceId, audienceId), ne(adAudienceDestinations.state, "removed")));
  return rows.map((r) => r.id).sort();
}

export async function createAudience(db: Db, by: User, input: AudienceInput): Promise<Refused | AudienceRow> {
  // Left out, names start where a followed Compliance preset holds them.
  const draft = await readDraft(db, input, null);
  if ("error" in draft) return draft;
  return db.transaction(async (tx) => {
    const id = newId("adn");
    const [row] = await tx.insert(adAudiences).values({ id, name: draft.name, segmentId: draft.segmentId, kind: draft.kind, sendNames: draft.sendNames, createdBy: by.id }).returning();
    if (draft.accountIds.length) await tx.insert(adAudienceDestinations).values(draft.accountIds.map((accountId) => ({ audienceId: id, accountId })));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.audience_created", targetType: "ad_audience", targetId: id, meta: { destinations: draft.accountIds.length } });
    return row!;
  });
}

/**
 * A waiting audience goes back to a draft (what was asked for is no longer what it is); a live one keeps syncing what
 * was released, and its page offers the new rules for release.
 */
export async function updateAudience(db: Db, by: User, id: string, input: AudienceInput): Promise<Refused | { audience: AudienceRow; changed: string[]; sentBackToDraft: boolean }> {
  return db.transaction((tx) => updateAudienceIn(tx, by, id, input));
}

/** In the caller's transaction, so Compliance's presets apply all or nothing. */
export async function updateAudienceIn(tx: Tx, by: User, id: string, input: AudienceInput): Promise<Refused | { audience: AudienceRow; changed: string[]; sentBackToDraft: boolean }> {
  const [current] = await tx.select().from(adAudiences).where(eq(adAudiences.id, id)).limit(1);
  if (!current || current.archivedAt) return { error: AUDIENCE_REFUSE.notFound };
  if (current.state === "removed") return { error: AUDIENCE_REFUSE.removed };
  const base: Draft = { name: current.name, segmentId: current.segmentId, kind: current.kind, accountIds: await destinationIds(tx, id), sendNames: current.sendNames };
  const next = await readDraft(tx, input, base);
  if ("error" in next) return next;
  const changed: string[] = (["name", "segmentId", "kind", "sendNames"] as const).filter((k) => next[k] !== base[k]).map((k) => (k === "segmentId" ? "segment" : k === "sendNames" ? "send_names" : k));
  const added = next.accountIds.filter((a) => !base.accountIds.includes(a));
  const taken = base.accountIds.filter((a) => !next.accountIds.includes(a));
  if (added.length || taken.length) changed.push("destinations");
  if (!changed.length) return { audience: current, changed, sentBackToDraft: false };
  const backToDraft = current.state === "waiting";
  const [row] = await tx
    .update(adAudiences)
    .set({
      name: next.name,
      segmentId: next.segmentId,
      kind: next.kind,
      sendNames: next.sendNames,
      version: current.version + 1,
      updatedAt: new Date(),
      ...(backToDraft ? { state: "draft" as const, askedBy: null, askedAt: null, askNote: null, askedFor: null, askedFingerprint: null, askedByAgent: false } : {}),
    })
    .where(eq(adAudiences.id, id))
    .returning();
  await changeDestinations(tx, current, added, taken);
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.audience_changed", targetType: "ad_audience", targetId: id, meta: { fields: changed.join(","), ...(backToDraft ? { sent_back_to_draft: true } : {}) } });
  return { audience: row!, changed, sentBackToDraft: backToDraft };
}

/**
 * A live audience's added destinations wait for the new rules' release; one taken away is stopping, never held: what
 * was released narrows at once, and its list is removed at the platform.
 */
async function changeDestinations(tx: Tx, a: AudienceRow, added: readonly string[], taken: readonly string[]): Promise<void> {
  if (added.length) {
    await tx
      .insert(adAudienceDestinations)
      .values(added.map((accountId) => ({ audienceId: a.id, accountId })))
      .onConflictDoUpdate({ target: [adAudienceDestinations.audienceId, adAudienceDestinations.accountId], set: { state: "pending", removedAt: null, failureKind: null, failureDetail: null, removeOwedAt: null } });
  }
  if (!taken.length) return;
  const live = a.state === "live" || a.state === "paused";
  if (!live) {
    await tx.delete(adAudienceDestinations).where(and(eq(adAudienceDestinations.audienceId, a.id), inArray(adAudienceDestinations.accountId, [...taken])));
    return;
  }
  const sent = a.released?.accountIds.filter((x) => taken.includes(x)) ?? [];
  if (a.released) {
    const released = { ...a.released, accountIds: a.released.accountIds.filter((x) => !taken.includes(x)) };
    await tx.update(adAudiences).set({ released, releasedFingerprint: fingerprintOf(released) }).where(eq(adAudiences.id, a.id));
  }
  // One never released was never sent: it goes. One that was is removed at its platform first.
  const unsent = taken.filter((x) => !sent.includes(x));
  if (unsent.length) await tx.delete(adAudienceDestinations).where(and(eq(adAudienceDestinations.audienceId, a.id), inArray(adAudienceDestinations.accountId, unsent)));
  for (const accountId of sent) await enqueueJob(tx, "paid.audience_remove", { audienceId: a.id, accountId }, { idempotencyKey: `paid-remove:${a.id}:${accountId}:${randomUUID()}` });
}

export interface DestinationView {
  accountId: string;
  platform: AdAccountPlatform;
  name: string;
  remoteId: string;
  practice: boolean;
  state: DestinationState;
  sizeWords: string | null;
  sizeValue: number | null;
  sizeReadAt: Date | null;
  failureKind: string | null;
  failureDetail: string | null;
  lastSyncedAt: Date | null;
  lastRun: { at: Date; added: number; removed: number; outcome: string | null } | null;
  /** Its connection no longer works, so the lists cannot be changed from here. */
  unreachable: boolean;
  released: boolean;
}

export interface AudienceView {
  id: string;
  name: string;
  segment: { id: string; name: string; kind: "dynamic" | "frozen"; archived: boolean };
  kind: AudienceKind;
  sendNames: boolean;
  state: AudienceState;
  version: number;
  destinations: DestinationView[];
  fingerprint: string | null;
  released: { fingerprint: string; by: string | null; at: Date; count: number | null; copy: ReleasedAudience } | null;
  differsFromReleased: boolean;
  ask: { byId: string | null; by: string | null; agent: boolean; at: Date; note: string | null; for: "start" | "new_rules" | "resume" | null; fingerprint: string | null } | null;
  sentBack: { reason: string; by: string | null; at: Date } | null;
  guardedAt: Date | null;
  /** The people the ten-times guard counted when it paused it: the size a person may accept. */
  guardedCount: number | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

async function namesOf(dbx: DbOrTx, ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const want = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!want.length) return new Map();
  return new Map((await dbx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, want))).map((u) => [u.id, u.name]));
}

async function viewsOf(dbx: DbOrTx, rows: AudienceRow[]): Promise<AudienceView[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const dests = await dbx
    .select({ d: adAudienceDestinations, a: adAccounts, c: adConnections })
    .from(adAudienceDestinations)
    .innerJoin(adAccounts, eq(adAccounts.id, adAudienceDestinations.accountId))
    .innerJoin(adConnections, eq(adConnections.id, adAccounts.connectionId))
    .where(inArray(adAudienceDestinations.audienceId, ids));
  const segs = await dbx.select({ id: segments.id, name: segments.name, kind: segments.kind, archivedAt: segments.archivedAt }).from(segments).where(inArray(segments.id, [...new Set(rows.map((r) => r.segmentId))]));
  const lastRuns = (await dbx.execute(sql`
    SELECT DISTINCT ON (audience_id, account_id) audience_id, account_id, finished_at, added, removed, outcome FROM ad_audience_runs
    WHERE audience_id IN ${ids} AND finished_at IS NOT NULL ORDER BY audience_id, account_id, finished_at DESC`)) as unknown as Array<{ audience_id: string; account_id: string; finished_at: string; added: number; removed: number; outcome: string | null }>;
  const lastRun = new Map(lastRuns.map((r) => [`${r.audience_id} ${r.account_id}`, { at: new Date(r.finished_at), added: r.added, removed: r.removed, outcome: r.outcome }]));
  const names = await namesOf(dbx, rows.flatMap((r) => [r.releasedBy, r.askedBy, r.sentBackBy, r.createdBy]));
  const out: AudienceView[] = [];
  for (const r of rows) {
    const seg = segs.find((s) => s.id === r.segmentId)!;
    const mine = dests.filter((x) => x.d.audienceId === r.id).sort((x, y) => PLATFORM_ORDER.indexOf(x.a.platform) - PLATFORM_ORDER.indexOf(y.a.platform) || x.a.name.localeCompare(y.a.name));
    const accountIds = mine.filter((x) => x.d.state !== "removed").map((x) => x.a.id);
    const now = await releasable(dbx, { segmentId: r.segmentId, kind: r.kind, accountIds, sendNames: r.sendNames });
    const fingerprint = now ? fingerprintOf(now) : null;
    out.push({
      id: r.id,
      name: r.name,
      segment: { id: seg.id, name: seg.name, kind: seg.kind, archived: seg.archivedAt !== null },
      kind: r.kind,
      sendNames: r.sendNames,
      state: r.state,
      version: r.version,
      destinations: mine.map(({ d, a, c }) => ({
        accountId: a.id,
        platform: a.platform,
        name: a.name,
        remoteId: a.remoteId,
        practice: c.platform === "practice",
        state: d.state,
        sizeWords: d.sizeWords,
        sizeValue: d.sizeValue,
        sizeReadAt: d.sizeReadAt,
        failureKind: d.failureKind,
        failureDetail: d.failureDetail,
        lastSyncedAt: d.lastSyncedAt,
        lastRun: lastRun.get(`${r.id} ${a.id}`) ?? null,
        unreachable: c.state !== "connected" || a.state === "removed",
        released: r.released ? r.released.accountIds.includes(a.id) : false,
      })),
      fingerprint,
      released: r.released && r.releasedFingerprint && r.releasedAt ? { fingerprint: r.releasedFingerprint, by: r.releasedBy ? (names.get(r.releasedBy) ?? null) : null, at: r.releasedAt, count: r.releasedCount, copy: r.released } : null,
      differsFromReleased: (r.state === "live" || r.state === "paused") && !!r.releasedFingerprint && fingerprint !== null && fingerprint !== r.releasedFingerprint,
      ask: r.askedAt ? { byId: r.askedBy, by: r.askedBy ? (names.get(r.askedBy) ?? null) : null, agent: r.askedByAgent, at: r.askedAt, note: r.askNote, for: r.askedFor, fingerprint: r.askedFingerprint } : null,
      sentBack: r.sentBackReason && r.sentBackAt ? { reason: r.sentBackReason, by: r.sentBackBy ? (names.get(r.sentBackBy) ?? null) : null, at: r.sentBackAt } : null,
      guardedAt: r.guardedAt,
      guardedCount: r.guardedAt ? r.guardedCount : null,
      createdBy: r.createdBy ? (names.get(r.createdBy) ?? null) : null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    });
  }
  return out;
}

export async function listAudiences(dbx: DbOrTx): Promise<AudienceView[]> {
  return viewsOf(dbx, await dbx.select().from(adAudiences).where(isNull(adAudiences.archivedAt)).orderBy(desc(adAudiences.updatedAt), desc(adAudiences.id)));
}

export async function getAudience(dbx: DbOrTx, id: string): Promise<AudienceView | null> {
  const [row] = await dbx.select().from(adAudiences).where(and(eq(adAudiences.id, id), isNull(adAudiences.archivedAt))).limit(1);
  return row ? ((await viewsOf(dbx, [row]))[0] ?? null) : null;
}

export interface RunView {
  id: string;
  accountId: string;
  account: string;
  platform: AdAccountPlatform;
  why: string;
  at: Date;
  added: number;
  removed: number;
  held: number;
  unusable: number;
  leftOut: number;
  outcome: string | null;
  failureKind: string | null;
}

export async function runsOf(dbx: DbOrTx, audienceId: string, limit = 30): Promise<RunView[]> {
  const rows = (await dbx.execute(sql`
    SELECT r.id, r.account_id, a.name, a.platform, r.why, coalesce(r.finished_at, r.started_at) AS at, r.added, r.removed, r.held, r.unusable, r.left_out, r.outcome, r.failure_kind
    FROM ad_audience_runs r JOIN ad_accounts a ON a.id = r.account_id
    WHERE r.audience_id = ${audienceId} ORDER BY r.started_at DESC, r.id DESC LIMIT ${limit}`)) as unknown as Array<{ id: string; account_id: string; name: string; platform: AdAccountPlatform; why: string; at: string; added: number; removed: number; held: number; unusable: number; left_out: Record<string, number> | null; outcome: string | null; failure_kind: string | null }>;
  return rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    account: r.name,
    platform: r.platform,
    why: r.why,
    at: new Date(r.at),
    added: r.added,
    removed: r.removed,
    held: r.held,
    unusable: r.unusable,
    leftOut: Object.values(r.left_out ?? {}).reduce((s, x) => s + Number(x || 0), 0),
    outcome: r.outcome,
    failureKind: r.failure_kind,
  }));
}

export async function storyOf(dbx: DbOrTx, a: AudienceView): Promise<Refused | AudiencePreview> {
  const live = (a.state === "live" || a.state === "paused") && a.released;
  return live
    ? previewAudience(dbx, { released: a.released!.copy, kind: a.released!.copy.kind, accountIds: a.released!.copy.accountIds, audienceId: a.id })
    : previewAudience(dbx, { segmentId: a.segment.id, kind: a.kind, accountIds: a.destinations.filter((d) => d.state !== "removed").map((d) => d.accountId), audienceId: a.id });
}

/**
 * Read in one pass over the contacts for the whole page rather than a full story per row. The same rules as
 * `storyOf`: a live or paused audience's released copy under the stricter rule, held people and unusable addresses
 * left out.
 */
export async function listCounts(dbx: DbOrTx, views: readonly AudienceView[]): Promise<Map<string, Refused | { willSend: number; inSegment: number }>> {
  const out = new Map<string, Refused | { willSend: number; inSegment: number }>();
  const current = await adsReach(dbx, "audiences");
  const parts: Array<{ id: string; scope: SQL; send: SQL }> = [];
  for (const a of views) {
    const live = (a.state === "live" || a.state === "paused") && a.released;
    const scoped = live ? releasedScope(a.released!.copy) : await segmentScope(dbx, a.segment.id).then((s) => ("error" in s ? s : s.where));
    if ("error" in scoped) {
      out.set(a.id, scoped);
      continue;
    }
    const reach = live ? stricterReach(reachOf(a.released!.copy), current) : current;
    const platforms = await platformsOf(dbx, live ? a.released!.copy.accountIds : a.destinations.filter((d) => d.state !== "removed").map((d) => d.accountId));
    const sendable = platforms.length ? sql.join(platforms.map((p) => sql`(${adsWhyNot(reach, p)}) IS NULL`), sql` OR `) : sql`(${adsWhyNot(reach, null)}) IS NULL`;
    const held = sql`EXISTS (SELECT 1 FROM ad_audience_held h WHERE h.audience_id = ${a.id} AND h.contact_id = c.id AND h.let_in_at IS NULL)`;
    parts.push({ id: a.id, scope: scoped, send: sql`(${scoped}) AND ${USABLE} AND NOT ${held} AND (${sendable})` });
  }
  if (!parts.length) return out;
  const columns = parts.map((p, i) => sql`count(*) FILTER (WHERE ${p.scope})::int AS ${sql.identifier(`in_${i}`)}, count(*) FILTER (WHERE ${p.send})::int AS ${sql.identifier(`send_${i}`)}`);
  const [row] = (await dbx.execute(sql`SELECT ${sql.join(columns, sql`, `)} FROM contacts c ${ADS_JOINS}`)) as unknown as Array<Record<string, number>>;
  parts.forEach((p, i) => out.set(p.id, { willSend: row![`send_${i}`]!, inSegment: row![`in_${i}`]! }));
  return out;
}
