import { type GrowthDeal } from "@codefox/shared/contracts/growth-fennec.ts";
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { fennecPeer } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { dealCreditDue, fennecDeals, fennecDealsState } from "@/lib/db/schema";
import { askFennec, type FennecTrouble } from "@/lib/fennec/client";
import { dealsChanged } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { applyStageNames, recordStageEntries } from "@/lib/journeys/stages";
import { tellManagers } from "@/lib/notifications/tell";
import { dealsRead } from "@/lib/outbound/deals";
import { DEALS_COPY } from "./words";

/**
 * Each page is applied in one transaction on the locked state row, so a page is never applied twice. A deal won then
 * reopened comes back with no `won_at` and leaves credit. A deal's link must be on Fennec's origin.
 */

export const DEALS_EVERY_MS = 10 * 60_000;
const PAGE = 200;
const MAX_PAGES = 25;
const DAY_MS = 24 * 3_600_000;
export const GONE_KEPT_MS = 30 * DAY_MS;

async function creditDue(tx: DbOrTx, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await tx.insert(dealCreditDue).values(ids.map((dealId) => ({ dealId }))).onConflictDoNothing();
}

export async function dealsState(dbx: DbOrTx): Promise<typeof fennecDealsState.$inferSelect> {
  const [row] = await dbx.select().from(fennecDealsState).where(eq(fennecDealsState.id, 1)).limit(1);
  if (row) return row;
  await dbx.insert(fennecDealsState).values({ id: 1 }).onConflictDoNothing();
  return (await dbx.select().from(fennecDealsState).where(eq(fennecDealsState.id, 1)).limit(1))[0]!;
}

/** Fennec's business time zone, when it is one this platform (and Postgres) knows; otherwise periods stay UTC. */
export function zoneOrNull(zone: string): string | null {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

const troubleWords = (why: FennecTrouble, status?: number): string => (status === 404 ? DEALS_COPY.noDoor : DEALS_COPY.trouble[why]);

function rowOf(d: GrowthDeal, origin: string, now: Date): typeof fennecDeals.$inferInsert {
  let url = `${origin}/deals/${encodeURIComponent(d.id)}`;
  try {
    if (new URL(d.url).origin === new URL(origin).origin) url = d.url;
  } catch {
    // A link that is not one keeps the deal's own address on Fennec.
  }
  return {
    id: d.id,
    title: d.title,
    companyId: d.companyId,
    companyName: d.companyName,
    status: d.status,
    valueMinor: d.valueMinor,
    currency: d.currency,
    openedAt: new Date(d.openedAt),
    // A won deal with no moment of winning in Fennec is taken as won when Fennec last changed it.
    wonAt: d.status === "won" ? new Date(d.wonAt ?? d.updatedAt) : null,
    lostAt: d.lostAt ? new Date(d.lostAt) : null,
    signedAt: d.signedAt ? new Date(d.signedAt) : null,
    contactFennecIds: d.contactIds,
    url,
    isTest: d.isTest,
    fennecUpdatedAt: new Date(d.updatedAt),
    seenAt: now,
    goneAt: null,
    // Absent from a Fennec that predates them.
    pipelineId: d.pipelineId ?? null,
    stageId: d.stageId ?? null,
    stageEnteredAt: d.stageEnteredAt ? new Date(d.stageEnteredAt) : null,
  };
}

export interface DealsRead {
  state: "done" | "more" | "off" | "trouble";
  read: number;
  why?: string;
}

export async function readDeals(db: Db = getDb(), opts: { full?: boolean; now?: () => Date } = {}): Promise<DealsRead> {
  const peer = fennecPeer();
  if (!peer) return { state: "off", read: 0 };
  const now = opts.now ?? (() => new Date());
  let read = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const state = await dealsState(db);
    const full = opts.full === true;
    const from = full ? state.fullCursor : state.cursor;
    const asked = await askFennec(dealsChanged, { cursor: from, limit: PAGE });
    if (!asked.ok) {
      if (asked.why === "off") return { state: "off", read };
      const why = troubleWords(asked.why, asked.status);
      await noteTrouble(db, why, now());
      return { state: "trouble", read, why };
    }
    const answer = asked.data;
    const applied = await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(fennecDealsState).where(eq(fennecDealsState.id, 1)).for("update");
      if (!locked || (full ? locked.fullCursor : locked.cursor) !== from) return null;
      const at = now();
      const rows = answer.deals.map((d) => rowOf(d, peer.origin, at));
      const wonBefore = rows.length
        ? new Map(
            (await tx.select({ id: fennecDeals.id, status: fennecDeals.status, stageId: fennecDeals.stageId, stageEnteredAt: fennecDeals.stageEnteredAt, fennecUpdatedAt: fennecDeals.fennecUpdatedAt }).from(fennecDeals).where(sql`${fennecDeals.id} IN (SELECT value FROM json_array_elements_text(${JSON.stringify(rows.map((r) => r.id))}::json))`)).map((r) => [r.id, r]),
          )
        : new Map();
      await applyStageNames(tx, answer, at);
      await recordStageEntries(tx, answer.deals, wonBefore, at);
      for (const r of rows) {
        // Never an older copy over a newer one (a Read now and the daily full read can cross).
        await tx
          .insert(fennecDeals)
          .values(r)
          .onConflictDoUpdate({ target: fennecDeals.id, set: { ...r, id: undefined } as Partial<typeof fennecDeals.$inferInsert>, setWhere: sql`${fennecDeals.fennecUpdatedAt} <= excluded.fennec_updated_at` });
      }
      // Outreach: a deal that moved to a stage that means conversation, or was won or lost, stops its people's sequences.
      await dealsRead(tx, rows.map((r) => ({ id: r.id!, status: r.status!, stageId: r.stageId ?? null, contactFennecIds: r.contactFennecIds ?? [] })), wonBefore, at);
      // A deal that is won now, or was won before, is credited again.
      await creditDue(tx, rows.filter((r) => r.status === "won" || wonBefore.get(r.id)?.status === "won").map((r) => r.id!));
      const set: Partial<typeof fennecDealsState.$inferInsert> = { readAt: at, defaultCurrency: answer.defaultCurrency, timeZone: zoneOrNull(answer.timeZone), trouble: null, troubleSince: null };
      if (full) {
        set.fullCursor = answer.next;
        if (!locked.fullStartedAt) set.fullStartedAt = at;
      } else set.cursor = answer.next;
      if (full && !answer.more) {
        // The whole of Fennec has been read since the full read began: whatever was not seen since is gone.
        const since = locked.fullStartedAt ?? at;
        const gone = await tx.update(fennecDeals).set({ goneAt: at }).where(and(lt(fennecDeals.seenAt, since), isNull(fennecDeals.goneAt))).returning({ id: fennecDeals.id, status: fennecDeals.status });
        await creditDue(tx, gone.filter((g) => g.status === "won").map((g) => g.id));
        await tx.delete(fennecDeals).where(lt(fennecDeals.goneAt, new Date(at.getTime() - GONE_KEPT_MS)));
        Object.assign(set, { fullCursor: null, fullStartedAt: null, fullReadAt: at });
      }
      const [counts] = await tx.execute<{ deals: number; won: number }>(sql`SELECT count(*)::int AS deals, count(*) FILTER (WHERE status = 'won')::int AS won FROM fennec_deals WHERE gone_at IS NULL AND NOT is_test`);
      Object.assign(set, { deals: counts!.deals, won: counts!.won });
      await tx.update(fennecDealsState).set(set).where(eq(fennecDealsState.id, 1));
      return rows.length;
    });
    if (applied === null) continue;
    read += applied;
    if (!answer.more) return { state: "done", read };
  }
  return { state: "more", read };
}

async function noteTrouble(db: Db, why: string, at: Date): Promise<void> {
  const state = await dealsState(db);
  const since = state.troubleSince ?? at;
  await db.update(fennecDealsState).set({ trouble: why, troubleSince: since }).where(eq(fennecDealsState.id, 1));
  if (at.getTime() - since.getTime() >= 3_600_000 && (!state.troubleSince || at.getTime() - state.troubleSince.getTime() < 3_600_000 + DEALS_EVERY_MS)) {
    await tellManagers(db, { topic: "trouble", tone: "warning", title: DEALS_COPY.troubleTitle, body: why, href: "/settings/connections#fennec", groupKey: `fennec_deals:${since.toISOString().slice(0, 10)}` });
  }
}

export async function runDealsRead(jobId: string, db: Db = getDb(), now = new Date()): Promise<void> {
  await enqueueNextRun(db, "revenue.deals_read", jobId, new Date(now.getTime() + DEALS_EVERY_MS));
  if (!fennecPeer()) return;
  const state = await dealsState(db);
  const fullDue = state.fullCursor !== null || !state.fullReadAt || now.getTime() - state.fullReadAt.getTime() >= DAY_MS;
  await readDeals(db, { full: fullDue });
}

export async function enqueueDealsReadOnBoot(db: Db = getDb()): Promise<void> {
  await enqueueChainOnBoot(db, "revenue.deals_read", `revenue.deals_read:boot:${new Date().toISOString().slice(0, 16)}`);
}

export async function readFennecDealsNow(db: Db, by: User): Promise<Refused | DealsRead> {
  if (!canManage(by)) return { error: DEALS_COPY.manage };
  if (!fennecPeer()) return { error: DEALS_COPY.notLinked };
  await writeAudit(db, { actor: { type: "user", id: by.id }, action: "fennec.deals_read_asked", targetType: "settings" });
  return readDeals(db);
}
