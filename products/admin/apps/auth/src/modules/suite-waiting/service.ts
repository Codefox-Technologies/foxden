import { createHash } from "node:crypto";
import { and, count, desc, eq, gt, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { identities, suiteWaitingCalls, type SuiteWaitingCallRow } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { activeOwners } from "@/modules/grants/service";
import { conn, inbox } from "@/modules/notifications/service";
import { TOPIC } from "@/modules/notifications/topics";
import type { WaitingStore, WaitingView } from "@/suite-mcp/outside";

/**
 * **Who decides**: the person the assistant acts for. What an agent with no person behind it asked is an
 * Owner's to decide. An Owner never sees another person's: the words in it are that person's.
 */

const DAY_MS = 86_400_000;
/** Also how long its outcome is kept for the assistant to read. */
export const WAITS_DAYS = 7;
/** Past it nothing is kept, so a loop cannot bury the calls worth reading. */
const MAX_WAITING = 100;
const ENTITY = "suite_waiting_call";

const since = (now: Date) => new Date(now.getTime() - WAITS_DAYS * DAY_MS);

/** These differ each time one call is asked: the key a product dedupes by, and the echo a gateway answers. */
const PER_ASK = new Set(["idempotency_key", "requestId", "confirm"]);
function fingerprint(tool: string, args: Record<string, unknown>): string {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value) ? value.map(sorted)
      : typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)]))
      : value;
  const asked = Object.fromEntries(Object.entries(args).filter(([key]) => !PER_ASK.has(key)));
  return createHash("sha256").update(JSON.stringify([tool, sorted(asked)])).digest("hex");
}

export async function keepCall(
  db: Db,
  caller: { identityId: string; keyId: string },
  call: Parameters<WaitingStore["keep"]>[0],
  now = new Date(),
): ReturnType<WaitingStore["keep"]> {
  const print = fingerprint(call.tool, call.arguments);
  const kept = await db.transaction(async (tx) => {
    // One at a time for a person, so two assistants asking at once are one row, one notice and one count.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`waiting:${caller.identityId}`}, 0))`);
    const mine = and(eq(suiteWaitingCalls.identityId, caller.identityId), eq(suiteWaitingCalls.status, "waiting"));
    await tx.delete(suiteWaitingCalls).where(and(mine, lt(suiteWaitingCalls.askedAt, since(now))));
    const [same] = await tx.select({ id: suiteWaitingCalls.id }).from(suiteWaitingCalls).where(and(mine, eq(suiteWaitingCalls.fingerprint, print)));
    if (same) return { id: same.id, again: true, first: false };
    const [held] = await tx.select({ n: count() }).from(suiteWaitingCalls).where(mine);
    if (held!.n >= MAX_WAITING) return null;
    const id = newId("hld");
    await tx.insert(suiteWaitingCalls).values({ id, identityId: caller.identityId, keyId: caller.keyId, ...call, fingerprint: print, askedAt: now });
    return { id, again: false, first: held!.n === 0 };
  });
  // Told once, when something starts waiting: a script that asks for twenty is one line in the bell.
  if (kept?.first) await tell(db, caller.identityId, call.does).catch((error) => console.warn(`[suite-waiting] notice not written: ${String(error).slice(0, 200)}`));
  return kept && { id: kept.id, again: kept.again };
}

/** The person themselves, or every Owner for an agent. */
export async function deciders(db: DbOrTx, identityId: string): Promise<string[]> {
  const [asker] = await db.select({ kind: identities.kind }).from(identities).where(eq(identities.id, identityId));
  if (asker?.kind !== "agent") return [identityId];
  return (await activeOwners(db)).map((o) => o.id);
}

async function tell(db: Db, identityId: string, does: string): Promise<void> {
  await inbox.notify(conn(db), {
    to: await deciders(db, identityId),
    topic: TOPIC.waiting.id,
    tone: "warning",
    title: "An assistant is waiting for your OK",
    body: `It wants to ${does}. Nothing goes out until you say so.`,
    href: "/waiting",
  });
}

export interface Decider {
  identityId: string;
  owner: boolean;
}

/** Their own, and for an Owner those of agents. */
const decides = (by: Decider): SQL =>
  or(
    eq(suiteWaitingCalls.identityId, by.identityId),
    by.owner ? inArray(suiteWaitingCalls.identityId, sql`(select id from identities where kind = 'agent')`) : undefined,
  )!;

export type WaitingRow = SuiteWaitingCallRow & { asker: string };

/** What waits oldest first, what was decided newest first. */
export async function waitingFor(db: DbOrTx, by: Decider, now = new Date()): Promise<{ waiting: WaitingRow[]; decided: WaitingRow[] }> {
  const rows = await db
    .select({ call: suiteWaitingCalls, name: identities.name, email: identities.email })
    .from(suiteWaitingCalls)
    .innerJoin(identities, eq(identities.id, suiteWaitingCalls.identityId))
    .where(and(decides(by), gt(suiteWaitingCalls.askedAt, since(now))))
    .orderBy(desc(suiteWaitingCalls.askedAt))
    .limit(300);
  const all = rows.map((r) => ({ ...r.call, asker: r.name ?? r.email }));
  return { waiting: all.filter((r) => r.status === "waiting").reverse(), decided: all.filter((r) => r.status !== "waiting").slice(0, 30) };
}

export async function listKept(db: DbOrTx, identityId: string, now = new Date()): Promise<WaitingView[]> {
  const rows = await db
    .select()
    .from(suiteWaitingCalls)
    .where(and(eq(suiteWaitingCalls.identityId, identityId), gt(suiteWaitingCalls.askedAt, since(now))))
    .orderBy(desc(suiteWaitingCalls.askedAt))
    .limit(50);
  return rows.map((r) => ({ id: r.id, tool: r.tool, does: r.does, status: r.status, askedAt: r.askedAt.toISOString(), decidedAt: r.decidedAt?.toISOString() ?? null, answer: r.answer }));
}

/**
 * One statement, so two clicks, or two tabs, are one decision. The audit row names the tool and never what it
 * would send.
 */
export async function decide(db: Db, id: string, by: Decider, yes: boolean, now = new Date()): Promise<SuiteWaitingCallRow | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(suiteWaitingCalls)
      .set({ status: yes ? "running" : "declined", decidedAt: now, decidedBy: by.identityId })
      .where(and(eq(suiteWaitingCalls.id, id), eq(suiteWaitingCalls.status, "waiting"), gt(suiteWaitingCalls.askedAt, since(now)), decides(by)))
      .returning();
    if (!row) return null;
    await writeAudit(tx, { actorIdentityId: by.identityId, action: yes ? "assistant_send.approved" : "assistant_send.declined", entityType: ENTITY, entityId: id, after: { tool: row.tool } });
    return row;
  });
}

export async function finish(db: DbOrTx, id: string, ok: boolean, answer: string): Promise<void> {
  await db.update(suiteWaitingCalls).set({ status: ok ? "done" : "failed", answer: answer.slice(0, 2_000) }).where(and(eq(suiteWaitingCalls.id, id), eq(suiteWaitingCalls.status, "running")));
}

/** What a call would have sent is not kept past the week. */
export async function purgeWaitingCalls(db: DbOrTx, now = new Date()): Promise<number> {
  return (await db.delete(suiteWaitingCalls).where(lt(suiteWaitingCalls.askedAt, since(now))).returning({ id: suiteWaitingCalls.id })).length;
}
