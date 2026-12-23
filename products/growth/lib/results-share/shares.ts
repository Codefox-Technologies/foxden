import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { assertPasswordPolicy, hashPassword } from "@codefox/shared/auth/password.ts";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { actorOf, writeAudit, type Stopper } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { resultsShareDays, resultsShares, trackedSites, users, type ShareChange } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { openBox, sealBox } from "@/lib/links/secrets";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { madeByTool, mustAsk, type Via } from "@/lib/outward/hold";
import type { RiderPart } from "@/lib/db/schema";
import { addsManagerPart, boardReportIds, currentParts, partsNeedManager, rideOf, riderParts, RIDE_LIMIT } from "@/lib/reports/riders";
import { REPORT_REFUSE } from "@/lib/reports/words";
import { SHARE_ENDS, SHARE_PERIODS, SHARE_REFUSE, SHARE_SECTIONS, type ShareSection } from "./words";

/**
 * A tool's link, and a tool's widening of a live one, wait for a person while the hold is on; a
 * narrowing, a revoke and a password put on never wait. A release is bound to the fingerprint the person
 * read. The token is shown once, kept as a digest and sealed so a member can copy it again.
 * A link made with a saved view, funnels or a board keeps what it was released with (`viewId`,
 * `funnelIds`, `boardId`); none can be added.
 */

export type ShareRow = typeof resultsShares.$inferSelect;
const SALT = "growth.results_share";
const DAY = 86_400_000;
export const SHARE_LIMITS = { name: 80, note: 500 } as const;

export interface ShareInput {
  name?: unknown;
  site_id?: unknown;
  sections?: unknown;
  periods?: unknown;
  fold_small?: unknown;
  ends?: unknown;
  password?: unknown;
  remove_password?: unknown;
  embed?: unknown;
  note?: unknown;
  /**
   * A person's Save: the fingerprint of the link its dialog showed, which a release of a waiting link must
   * match.
   */
  fingerprint?: unknown;
  // At most 10 saved reports.
  report_ids?: unknown;
}

const digestOf = (token: string) => createHash("sha256").update(token).digest("hex");
export const sealToken = (id: string, token: string) => sealBox(token, { salt: SALT, aad: id });
export const openToken = (row: Pick<ShareRow, "id" | "tokenSealed">): string | null => openBox(row.tokenSealed, { salt: SALT, aad: row.id });

/** Its digest is compared in constant time. */
export async function shareByToken(dbx: DbOrTx, token: string): Promise<ShareRow | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const digest = digestOf(token);
  const [row] = await dbx.select().from(resultsShares).where(eq(resultsShares.tokenDigest, digest)).limit(1);
  if (!row) return null;
  return timingSafeEqual(Buffer.from(row.tokenDigest), Buffer.from(digest)) ? row : null;
}

const list = (v: unknown): string[] | null => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : null);
const flag = (v: unknown) => v === true || v === "true" || v === "on";
const endsAt = (word: string, now: Date): Date | null => (word === "30d" ? new Date(now.getTime() + 30 * DAY) : word === "90d" ? new Date(now.getTime() + 90 * DAY) : word === "1y" ? new Date(now.getTime() + 365 * DAY) : null);

/** A change to any part a person reads before releasing is a new fingerprint. */
export function shareFingerprint(s: Pick<ShareRow, "sections" | "funnelIds" | "siteId" | "viewId" | "periods" | "endsAt" | "passwordSetAt" | "embed" | "foldSmall" | "reportIds" | "boardId" | "parts">): string {
  // A link that carries no reports or board reads as it did before they existed, so its release stands.
  const riders = s.reportIds.length || s.boardId ? [[...s.reportIds].sort(), s.boardId, Object.entries(s.parts).sort(([a], [b]) => a.localeCompare(b)).map(([id, p]) => [id, p.fp, p.manager])] : [];
  const parts = [
    ...riders,
    [...s.sections].sort(),
    [...s.funnelIds].sort(),
    s.siteId,
    s.viewId,
    [...s.periods].sort(),
    s.endsAt?.toISOString() ?? null,
    s.passwordSetAt?.toISOString() ?? null,
    s.embed,
    s.foldSmall,
  ];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

type Shape = Pick<ShareRow, "name" | "siteId" | "viewId" | "sections" | "funnelIds" | "periods" | "foldSmall" | "embed" | "endsAt" | "reportIds" | "boardId" | "parts">;

/**
 * Only what this person may put there. A report or board kept keeps its released fingerprint, so a
 * change to it since stays out until a person releases it; one newly chosen is taken as it is now.
 */
async function readRiders(dbx: DbOrTx, by: User, input: ShareInput, was: Shape | null): Promise<Refused | Pick<Shape, "reportIds" | "boardId" | "parts">> {
  const reportIds = input.report_ids === undefined ? (was?.reportIds ?? []) : [...new Set(list(input.report_ids) ?? [])];
  const boardId = was?.boardId ?? null;
  const old = was?.parts ?? {};
  const fresh = await riderParts(dbx, by, reportIds.filter((id) => !old[id]));
  if ("error" in fresh) return fresh;
  const parts: Record<string, RiderPart> = { ...fresh.parts };
  for (const id of reportIds) parts[id] ??= old[id]!;
  if (boardId) {
    const board = (await currentParts(dbx, [boardId])).boards.get(boardId);
    for (const id of [boardId, ...(board ? boardReportIds(board) : [])]) if (old[id]) parts[id] = old[id];
  }
  if (reportIds.length > RIDE_LIMIT) return { error: REPORT_REFUSE.rideTooMany };
  return { reportIds, boardId, parts };
}

/** Over what it was, or why it is refused. */
async function readShape(dbx: DbOrTx, by: User, input: ShareInput, was: Shape | null, now: Date): Promise<Refused | Shape> {
  const name = input.name === undefined && was ? was.name : typeof input.name === "string" ? input.name.trim().replace(/\s+/g, " ") : "";
  if (!name || name.length > SHARE_LIMITS.name) return { error: SHARE_REFUSE.name };
  let siteId = was?.siteId ?? null;
  if (input.site_id !== undefined) {
    const raw = typeof input.site_id === "string" ? input.site_id.trim() : "";
    siteId = null;
    if (raw && raw !== "all") {
      const [site] = await dbx.select({ id: trackedSites.id }).from(trackedSites).where(eq(trackedSites.id, raw)).limit(1);
      if (!site) return { error: SHARE_REFUSE.site(raw) };
      siteId = site.id;
    }
  }
  // A saved view's filters stay locked on the link, for the site it was made of.
  const viewId = was?.viewId ?? null;
  if (viewId && siteId !== was!.siteId) return { error: SHARE_REFUSE.viewSite };
  const riders = await readRiders(dbx, by, input, was);
  if ("error" in riders) return riders;
  const sections = input.sections === undefined && was ? was.sections : list(input.sections);
  // A link shows something: a section or a report. A retired section stays only on a link that had it.
  if (!sections || (!sections.length && !riders.reportIds.length && !riders.boardId) || sections.some((s) => !(SHARE_SECTIONS as readonly string[]).includes(s) && !was?.sections.includes(s))) return { error: SHARE_REFUSE.sections };
  const periods = input.periods === undefined ? (was?.periods ?? ["30d", "90d"]) : list(input.periods);
  if (!periods || !periods.length || periods.some((p) => !(SHARE_PERIODS as readonly string[]).includes(p))) return { error: SHARE_REFUSE.periods };
  let ends = was?.endsAt ?? endsAt("90d", now);
  if (input.ends !== undefined) {
    if (typeof input.ends !== "string" || !(SHARE_ENDS as readonly string[]).includes(input.ends)) return { error: SHARE_REFUSE.ends };
    ends = endsAt(input.ends, now);
  }
  return {
    name,
    siteId,
    viewId,
    sections: [...new Set(sections)].sort((a, b) => SHARE_SECTIONS.indexOf(a as ShareSection) - SHARE_SECTIONS.indexOf(b as ShareSection)),
    funnelIds: sections.includes("funnels") ? (was?.funnelIds ?? []) : [],
    periods: SHARE_PERIODS.filter((p) => periods.includes(p)),
    foldSmall: input.fold_small === undefined ? (was?.foldSmall ?? false) : flag(input.fold_small),
    embed: input.embed === undefined ? (was?.embed ?? false) : flag(input.embed),
    endsAt: ends,
    ...riders,
  };
}

/** A section or a period added, a later (or no) end, embed on, the password off, the fold off. */
export function widens(was: Shape & { passwordHash: string | null }, now: Shape, passwordOff: boolean): boolean {
  const more = (a: readonly string[], b: readonly string[]) => b.some((x) => !a.includes(x));
  return (
    more(was.sections, now.sections) ||
    more(was.periods, now.periods) ||
    more(was.reportIds, now.reportIds) ||
    Object.entries(now.parts).some(([id, p]) => was.parts[id]?.fp !== p.fp) ||
    (was.endsAt !== null && (now.endsAt === null || now.endsAt > was.endsAt)) ||
    (!was.embed && now.embed) ||
    (was.foldSmall && !now.foldSmall) ||
    was.siteId !== now.siteId ||
    (passwordOff && was.passwordHash !== null)
  );
}

async function passwordColumns(raw: unknown, now: Date): Promise<Refused | { passwordHash: string; passwordSetAt: Date; passwordMisses: 0; passwordMissesOn: null }> {
  const pw = typeof raw === "string" ? raw : "";
  try {
    assertPasswordPolicy(pw);
  } catch {
    return { error: SHARE_REFUSE.password };
  }
  return { passwordHash: await hashPassword(pw), passwordSetAt: now, passwordMisses: 0, passwordMissesOn: null };
}

/** Waiting for a person when a tool asks while the hold is on. Answers its token once. */
export async function createShare(db: Db, by: User, input: ShareInput, via: Via, now = new Date()): Promise<Refused | { share: ShareRow; token: string }> {
  return db.transaction(async (tx) => {
    const shape = await readShape(tx, by, input, null, now);
    if ("error" in shape) return shape;
    if (shape.sections.includes("revenue") && !canManage(by)) return { error: SHARE_REFUSE.revenue };
    if (partsNeedManager(shape.parts) && !canManage(by)) return { error: REPORT_REFUSE.rideManager };
    const note = typeof input.note === "string" ? input.note.trim() : "";
    if (note.length > SHARE_LIMITS.note) return { error: SHARE_REFUSE.note };
    const password = input.password !== undefined && input.password !== "" ? await passwordColumns(input.password, now) : null;
    if (password && "error" in password) return password;
    if (password && shape.embed) return { error: SHARE_REFUSE.embedPassword };
    const id = newId("rsh");
    const token = randomBytes(32).toString("base64url");
    const ask = await mustAsk(tx, by, via);
    const row = { ...shape, passwordSetAt: password?.passwordSetAt ?? null };
    const fingerprint = shareFingerprint(row);
    const [share] = await tx
      .insert(resultsShares)
      .values({
        id,
        ...shape,
        tokenDigest: digestOf(token),
        tokenSealed: sealToken(id, token),
        ...(password ?? {}),
        state: ask ? "waiting" : "live",
        fingerprint,
        // A tool's link goes live while the hold is off, yet no person released it: its reports and board draw
        // once a person's Save does.
        ...(ask ? { askedBy: by.id, askedAt: now, askNote: note || null } : { releasedFingerprint: fingerprint, releasedBy: madeByTool(by, via) ? null : by.id, releasedAt: now }),
        createdBy: by.id,
      })
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: ask ? "share.asked" : "share.created", targetType: "results_share", targetId: id });
    if (ask) await tellAsked(tx, by, share!, note);
    return { share: share!, token };
  });
}

const hrefOf = (id: string): string => `/results/reports#${id}`;

const tellAsked = (tx: DbOrTx, by: User, s: Pick<ShareRow, "id" | "name">, note: string): Promise<void> =>
  tellManagers(tx, { topic: "asks", tone: "accent", title: `${by.name || "An assistant"} asks to share results: ${s.name}`, body: note || "Nobody outside sees it until a person releases it.", href: hrefOf(s.id), groupKey: `results-share:${s.id}:ask` });

const NO_PASSWORD = { passwordHash: null, passwordSetAt: null, passwordMisses: 0, passwordMissesOn: null } as const;

const changeOf = (s: Shape, removePassword: boolean): ShareChange => ({ ...s, endsAt: s.endsAt?.toISOString() ?? null, removePassword });
const shapeOf = (c: ShareChange): Omit<Shape, "reportIds" | "boardId" | "parts"> & Partial<Pick<Shape, "reportIds" | "boardId" | "parts">> => ({
  name: c.name,
  siteId: c.siteId,
  viewId: c.viewId,
  sections: c.sections,
  funnelIds: c.funnelIds,
  periods: c.periods,
  foldSmall: c.foldSmall,
  embed: c.embed,
  endsAt: c.endsAt ? new Date(c.endsAt) : null,
  // A change asked before reports rode links carries none of theirs: the link's own stand.
  ...(c.reportIds ? { reportIds: c.reportIds, boardId: c.boardId ?? null, parts: c.parts ?? {} } : {}),
});
/** What a person would release. */
const asked = (row: ShareRow): ShareRow =>
  row.askedChange ? { ...row, ...shapeOf(row.askedChange), ...(row.askedChange.removePassword ? NO_PASSWORD : {}) } : row;

/**
 * A person's change applies (and releases a link that waited, when they may decide it). A tool's
 * narrowing applies at once; while the hold is on, its widening of a live link waits beside it
 * (`asked_change`) while the link keeps showing what was released. A new password always applies at
 * once.
 */
export async function updateShare(db: Db, by: User, id: string, input: ShareInput, via: Via, now = new Date()): Promise<Refused | ShareRow> {
  const done = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(resultsShares).where(eq(resultsShares.id, id)).for("update").limit(1);
    if (!row) return { error: SHARE_REFUSE.notFound(id) };
    if (row.state === "ended" || row.state === "revoked") return { error: SHARE_REFUSE.over };
    // A tool's further change is read over what already waits, so the waiting change is always one whole
    // shape; a person's is read over the link as it is.
    const tool = madeByTool(by, via);
    const base = tool ? asked(row) : row;
    const shape = await readShape(tx, by, input, base, now);
    if ("error" in shape) return shape;
    if (shape.sections.includes("revenue") && !row.sections.includes("revenue") && !canManage(by)) return { error: SHARE_REFUSE.revenue };
    if (addsManagerPart(row.parts, shape.parts) && !canManage(by)) return { error: REPORT_REFUSE.rideManager };
    const note = typeof input.note === "string" ? input.note.trim() : "";
    if (note.length > SHARE_LIMITS.note) return { error: SHARE_REFUSE.note };
    const passwordOff = flag(input.remove_password) || (tool && row.askedChange?.removePassword === true && input.password === undefined);
    const password = !passwordOff && input.password !== undefined && input.password !== "" ? await passwordColumns(input.password, now) : null;
    if (password && "error" in password) return password;
    if (shape.embed && (password || (!passwordOff && row.passwordHash))) return { error: SHARE_REFUSE.embedPassword };
    // Showing more of a link that shares revenue is a manager's act.
    const wider = widens(row, shape, passwordOff);
    if (wider && (row.sections.includes("revenue") || shape.sections.includes("revenue") || partsNeedManager(row.parts) || partsNeedManager(shape.parts)) && !canManage(by)) return { error: SHARE_REFUSE.widenRevenue };
    const ask = wider && (await mustAsk(tx, by, via));
    const action = ask ? "share.asked" : "share.changed";
    let set: Partial<typeof resultsShares.$inferInsert>;
    if (ask && row.state === "live") {
      // The live link stays as released (a new password excepted); the rest waits.
      const waiting = { ...row, ...(password ?? {}), ...shape, ...(passwordOff ? NO_PASSWORD : {}) };
      set = { ...(password ?? {}), askedChange: changeOf(shape, passwordOff), fingerprint: shareFingerprint(waiting), askedBy: by.id, askedAt: now, askNote: note || null, sentBackNote: null };
      if (password) set.releasedFingerprint = shareFingerprint({ ...row, ...password });
    } else {
      const after = { ...row, ...shape, ...(passwordOff ? NO_PASSWORD : (password ?? {})) };
      const fingerprint = shareFingerprint(after);
      // A tool never releases a waiting link, whoever's it is: only a person's own Save does.
      const release = !ask && (row.state === "live" || (!tool && decidesShare(by, after)));
      // A Save that releases a waiting link releases what its dialog showed: a change since (a tool's, made
      // while the dialog was open) is refused, so nobody releases what they never saw.
      if (release &&row.state !== "live" && input.fingerprint !== row.fingerprint) return { error: SHARE_REFUSE.stale };
      // The riders answer with the releaser's rights, so it moves only to a person who releases: their Save of
      // a waiting link, of a live one they show more of, or of one no person has released. A narrowing, and a
      // tool's change, keep the person and the moment: a tool is never the releaser.
      const releaser = release && !tool && (row.state !== "live" || wider || !row.releasedBy);
      set = {
        ...shape,
        ...(passwordOff ? NO_PASSWORD : (password ?? {})),
        askedChange: null,
        fingerprint,
        ...(release ? { state: "live" as const, releasedFingerprint: fingerprint, ...(releaser ? { releasedBy: by.id, releasedAt: now } : {}) } : { askedBy: by.id, askedAt: now, askNote: note || row.askNote }),
      };
    }
    const [saved] = await tx.update(resultsShares).set(set).where(eq(resultsShares.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action, targetType: "results_share", targetId: id });
    if (ask) await tellAsked(tx, by, row, note);
    // A person's Save is read over the link as released and drops what waited beside it: a report or board
    // changed since its release still waits for a person, asked again.
    return (await askChanged(tx, by, saved!, now)) ?? saved!;
  });
  if (!("error" in done)) forgetShare(id);
  return done;
}

/** Never held; it answers "ended" at once. */
export async function revokeShare(db: Db, by: Stopper, id: string, now = new Date()): Promise<Refused | ShareRow> {
  const done = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(resultsShares).where(eq(resultsShares.id, id)).for("update").limit(1);
    if (!row) return { error: SHARE_REFUSE.notFound(id) };
    if (row.state === "revoked") return row;
    const [saved] = await tx.update(resultsShares).set({ state: "revoked", revokedAt: now, revokedBy: by?.id ?? null }).where(eq(resultsShares.id, id)).returning();
    await writeAudit(tx, { actor: actorOf(by), action: "share.revoked", targetType: "results_share", targetId: id });
    return saved!;
  });
  forgetShare(id);
  return done;
}

/** A manager for one with revenue, anyone who can use Growth otherwise; never an agent. */
export const decidesShare = (by: User, s: Pick<ShareRow, "sections"> & { parts?: ShareRow["parts"] }): boolean =>
  by.kind !== "agent" && ((!s.sections.includes("revenue") && !partsNeedManager(s.parts)) || canManage(by));

/** Made by a tool and not released, or live with a tool's widening beside it. */
export const shareWaits = (s: Pick<ShareRow, "state" | "askedChange">): boolean => s.state === "waiting" || (s.state === "live" && s.askedChange !== null);

/** The waiting link, or the live one with its waiting change. */
export const shareAsked = asked;

/** As the person read it. */
export async function releaseShare(db: Db, by: User, id: string, fingerprint: string, now = new Date()): Promise<Refused | ShareRow> {
  const done = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(resultsShares).where(eq(resultsShares.id, id)).for("update").limit(1);
    if (!row) return { error: SHARE_REFUSE.notFound(id) };
    if (by.kind === "agent") return { error: SHARE_REFUSE.agent };
    if (!shareWaits(row)) return { error: SHARE_REFUSE.notWaiting };
    const after = asked(row);
    if (!decidesShare(by, after)) return { error: SHARE_REFUSE.decide };
    if (row.fingerprint !== fingerprint) return { error: SHARE_REFUSE.stale };
    const change = row.askedChange ? { ...shapeOf(row.askedChange), ...(row.askedChange.removePassword ? NO_PASSWORD : {}) } : {};
    const [saved] = await tx
      .update(resultsShares)
      .set({ ...change, askedChange: null, state: "live", releasedFingerprint: row.fingerprint, releasedBy: by.id, releasedAt: now })
      .where(eq(resultsShares.id, id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "share.released", targetType: "results_share", targetId: id });
    await tellPerson(tx, row.askedBy, { topic: "answers", tone: "success", title: `${by.name || "A person"} released your link to results, ${saved!.name}`, href: hrefOf(id), groupKey: `results-share:${id}:answer` }, by.id);
    return saved!;
  });
  forgetShare(id);
  return done;
}

/**
 * A link that never went live goes no further; a live link's waiting change is dropped, and the link
 * goes on as it was released.
 */
export async function sendBackShare(db: Db, by: User, id: string, reason: string, now = new Date()): Promise<Refused | ShareRow> {
  if (reason.trim().length > SHARE_LIMITS.note) return { error: SHARE_REFUSE.note };
  const done = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(resultsShares).where(eq(resultsShares.id, id)).for("update").limit(1);
    if (!row) return { error: SHARE_REFUSE.notFound(id) };
    if (by.kind === "agent") return { error: SHARE_REFUSE.agent };
    if (!shareWaits(row)) return { error: SHARE_REFUSE.notWaiting };
    if (!decidesShare(by, asked(row))) return { error: SHARE_REFUSE.decide };
    const note = reason.trim() || null;
    const set: Partial<typeof resultsShares.$inferInsert> =
      row.state === "waiting"
        ? { state: "revoked", revokedAt: now, revokedBy: by.id, sentBackNote: note }
        : { askedChange: null, fingerprint: row.releasedFingerprint ?? shareFingerprint(row), sentBackNote: note };
    const [saved] = await tx.update(resultsShares).set(set).where(eq(resultsShares.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "share.sent_back", targetType: "results_share", targetId: id });
    await tellPerson(tx, row.askedBy, { topic: "answers", tone: "warning", title: `${by.name || "A person"} sent back your link to results, ${row.name}`, body: note, href: hrefOf(id), groupKey: `results-share:${id}:answer` }, by.id);
    return saved!;
  });
  forgetShare(id);
  return done;
}

/**
 * Each kept part's fingerprint now, and whether it needs a manager. A part gone (deleted) keeps its
 * released entry: it simply draws no more.
 */
export async function partsNow(dbx: DbOrTx, s: Pick<Shape, "reportIds" | "boardId" | "parts">): Promise<Record<string, RiderPart>> {
  const keys = [...new Set([...Object.keys(s.parts), ...s.reportIds, ...(s.boardId ? [s.boardId] : [])])];
  const first = await currentParts(dbx, keys);
  const board = s.boardId ? first.boards.get(s.boardId) : undefined;
  const extra = board ? boardReportIds(board).filter((id) => !keys.includes(id)) : [];
  const more = extra.length ? await currentParts(dbx, extra) : null;
  const out: Record<string, RiderPart> = {};
  const cardIds = new Set(board ? boardReportIds(board) : []);
  for (const id of [...keys, ...extra]) {
    if (id !== s.boardId && !s.reportIds.includes(id) && !cardIds.has(id)) continue;
    const r = first.reports.get(id) ?? more?.reports.get(id);
    const fp = first.fps.get(id) ?? more?.fps.get(id);
    if (r && fp) out[id] = { fp, manager: rideOf(r).manager };
    else if (!fp && s.parts[id]) out[id] = s.parts[id]!;
  }
  if (s.boardId && board) out[s.boardId] = { fp: first.fps.get(s.boardId)!, manager: Object.entries(out).some(([id, p]) => id !== s.boardId && cardIds.has(id) && p.manager) };
  return out;
}

const sameParts = (a: Readonly<Record<string, RiderPart>>, b: Readonly<Record<string, RiderPart>>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([id, p]) => b[id]?.fp === p.fp && b[id]?.manager === p.manager);

/**
 * Every link that carries it and has not ended goes back to a person. A live one keeps drawing what was
 * released (the changed part is left out) while the change waits beside it. Nothing here releases. `by`
 * is who changed it, or null for the system.
 */
export async function ridersChanged(tx: DbOrTx, by: Pick<User, "id"> | null, ids: readonly string[], now = new Date()): Promise<number> {
  if (!ids.length) return 0;
  const list = sql.join(ids.map((id) => sql`${id}`), sql`, `);
  const rows = await tx
    .select()
    .from(resultsShares)
    .where(sql`${resultsShares.state} IN ('waiting', 'live') AND (${resultsShares.reportIds} && ARRAY[${list}]::text[] OR ${resultsShares.boardId} IN (${list}) OR ${resultsShares.parts} ?| ARRAY[${list}]::text[])`)
    .orderBy(asc(resultsShares.id))
    .for("update");
  let n = 0;
  for (const row of rows) if (await askChanged(tx, by, row, now)) n++;
  return n;
}

/** Null when no part changed. */
async function askChanged(tx: DbOrTx, by: Pick<User, "id"> | null, row: ShareRow, now: Date): Promise<ShareRow | null> {
  const cur = asked(row);
  const parts = await partsNow(tx, cur);
  if (sameParts(parts, cur.parts)) return null;
  let set: Partial<typeof resultsShares.$inferInsert>;
  if (row.state === "waiting") set = { parts, fingerprint: shareFingerprint({ ...row, parts }) };
  else {
    const shape: Shape = { ...cur, parts };
    const removePassword = row.askedChange?.removePassword === true;
    set = { askedChange: changeOf(shape, removePassword), fingerprint: shareFingerprint({ ...row, ...shape, ...(removePassword ? NO_PASSWORD : {}) }), askedBy: by?.id ?? null, askedAt: now, sentBackNote: null };
  }
  const [saved] = await tx.update(resultsShares).set(set).where(eq(resultsShares.id, row.id)).returning();
  await writeAudit(tx, { actor: by ? { type: "user", id: by.id } : { type: "system" }, action: "share.asked", targetType: "results_share", targetId: row.id });
  if (row.state === "live") await tellManagers(tx, { topic: "asks", tone: "accent", title: `A saved report or board on the link ${row.name} changed`, body: "People with the link do not see the changed part until a person releases it.", href: hrefOf(row.id), groupKey: `results-share:${row.id}:ask` });
  forgetShare(row.id);
  return saved!;
}

export interface ShareView {
  share: ShareRow;
  askedByName: string | null;
  askedByAgent: boolean;
  views30: number;
}

/** Newest first, or only those that wait for a person, oldest ask first. */
export async function listShares(dbx: DbOrTx, opts: { waiting?: boolean } = {}, now = new Date()): Promise<ShareView[]> {
  const rows = await dbx
    .select({ share: resultsShares, name: users.name, kind: users.kind })
    .from(resultsShares)
    .leftJoin(users, eq(users.id, resultsShares.askedBy))
    .where(opts.waiting ? sql`(${resultsShares.state} = 'waiting' OR (${resultsShares.state} = 'live' AND ${resultsShares.askedChange} IS NOT NULL))` : undefined)
    .orderBy(opts.waiting ? asc(resultsShares.askedAt) : desc(resultsShares.createdAt));
  const since = new Date(now.getTime() - 30 * DAY).toISOString().slice(0, 10);
  const views = await dbx
    .select({ id: resultsShareDays.shareId, n: sql<number>`sum(${resultsShareDays.views})::int` })
    .from(resultsShareDays)
    .where(sql`${resultsShareDays.day} >= ${since}::date`)
    .groupBy(resultsShareDays.shareId);
  const by = new Map(views.map((v) => [v.id, Number(v.n)]));
  return rows.map((r) => ({ share: r.share, askedByName: r.name, askedByAgent: r.kind === "agent", views30: by.get(r.share.id) ?? 0 }));
}

export async function getShare(dbx: DbOrTx, id: string): Promise<ShareRow | null> {
  const [row] = await dbx.select().from(resultsShares).where(eq(resultsShares.id, id)).limit(1);
  return row ?? null;
}

export const shareLink = (base: string, row: Pick<ShareRow, "id" | "tokenSealed">): string | null => {
  const token = openToken(row);
  return token ? `${base.replace(/\/$/, "")}/share/${token}` : null;
};

// Each share's figures for a period, worked out at most once per 5 minutes.

const CACHE = ((globalThis as { __growthShareCache?: Map<string, { at: number; value: Promise<unknown> }> }).__growthShareCache ??= new Map());
export const SHARE_CACHE = { ms: 5 * 60_000, entries: 500 } as const;

/** One at a time per share and period. */
export function cachedFigures<T>(key: string, work: () => Promise<T>, now = Date.now()): Promise<T> {
  const had = CACHE.get(key);
  if (had && now - had.at < SHARE_CACHE.ms) return had.value as Promise<T>;
  if (CACHE.size >= SHARE_CACHE.entries) CACHE.delete(CACHE.keys().next().value!);
  const value = work().catch((err: unknown) => {
    CACHE.delete(key);
    throw err;
  });
  CACHE.set(key, { at: now, value });
  return value;
}

export function forgetShare(id: string): void {
  for (const k of CACHE.keys()) if (k.startsWith(`${id}|`)) CACHE.delete(k);
}

// Hourly: a live link past its end is ended.

export async function endShares(db: Db, now = new Date()): Promise<number> {
  const ended = await db.transaction(async (tx) => {
    const rows = await tx.update(resultsShares).set({ state: "ended" }).where(and(eq(resultsShares.state, "live"), sql`${resultsShares.endsAt} <= ${now.toISOString()}::timestamptz`)).returning({ id: resultsShares.id });
    for (const r of rows) await writeAudit(tx, { actor: { type: "system" }, action: "share.ended", targetType: "results_share", targetId: r.id });
    return rows;
  });
  for (const r of ended) forgetShare(r.id);
  return ended.length;
}

export async function runSharesEndJob(jobId: string, db: Db = getDb(), now = new Date()): Promise<void> {
  await endShares(db, now).catch((err: unknown) => console.error("analytics: ending shares failed", err));
  await enqueueNextRun(db, "analytics.shares_end", jobId, new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000 + 3_600_000));
}

export async function enqueueSharesEndOnBoot(db: Db = getDb()): Promise<void> {
  await enqueueChainOnBoot(db, "analytics.shares_end", `analytics.shares_end:boot:${new Date().toISOString().slice(0, 13)}`);
}
