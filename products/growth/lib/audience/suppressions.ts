import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { contacts, suppressions, users, type SuppressionReason, type SuppressionSource } from "@/lib/db/schema";
import { linked } from "@/lib/fennec/state";
import { LIFT_COPY } from "@/lib/fennec/words";
import { madeByTool, type Via } from "@/lib/outward/hold";
import { escapeLike, isEmail, normalizeEmail } from "./email";
import { LIMITS, REASON_COPY, REFUSE } from "./words";
import { HEAD } from "@/lib/brand/head";

/**
 * A live row means the address is never mailed, whatever its subscriptions say. Fennec's own unsubscribes (reason
 * `fennec`) are the mirror's to put on and lift. An entry taken off here is taken back in Fennec too: until it does,
 * its own flag keeps the address on the list as Fennec's.
 */

export interface SuppressionEntry {
  normalizedEmail: string;
  reason: SuppressionReason;
  source: SuppressionSource;
  note?: string | null;
  by?: string | null;
}

/**
 * An address already live there keeps its reason; one there for Fennec's unsubscribe takes the new one too, so Fennec
 * clearing its flag never lifts a no said here. Either way a lift still on its way to Fennec is called off: this no
 * is newer.
 */
export async function suppressAddresses(tx: DbOrTx, entries: readonly SuppressionEntry[]): Promise<string[]> {
  const unique = new Map(entries.map((e) => [e.normalizedEmail, e]));
  if (unique.size === 0) return [];
  const rows = await tx
    .insert(suppressions)
    .values(
      [...unique.values()].map((e) => ({
        normalizedEmail: e.normalizedEmail,
        reason: e.reason,
        source: e.source,
        note: e.note ?? null,
        createdBy: e.by ?? null,
      })),
    )
    .onConflictDoUpdate({
      target: suppressions.normalizedEmail,
      set: {
        reason: sql`excluded.reason`,
        source: sql`excluded.source`,
        note: sql`excluded.note`,
        createdAt: sql`now()`,
        createdBy: sql`excluded.created_by`,
        removedAt: sql`NULL`,
        removedBy: sql`NULL`,
        // Back on the list is news to Fennec again, while the link is on.
        fennecToldAt: sql`NULL`,
        fennecLiftOf: sql`NULL`,
        fennecLiftAt: sql`NULL`,
        fennecLiftBy: sql`NULL`,
        fennecLiftAnswer: sql`NULL`,
      },
      setWhere: sql`${suppressions.removedAt} IS NOT NULL OR ${suppressions.reason} = 'fennec'`,
    })
    .returning({ normalizedEmail: suppressions.normalizedEmail });
  const added = rows.map((r) => r.normalizedEmail);
  if (added.length) await (await import("./suppression-hooks")).suppressed(tx, added.map((a) => unique.get(a)!));
  return added;
}

export async function liveSuppressions(dbx: DbOrTx, addresses: readonly string[]): Promise<Map<string, SuppressionReason>> {
  if (addresses.length === 0) return new Map();
  const rows = await dbx
    .select({ normalizedEmail: suppressions.normalizedEmail, reason: suppressions.reason })
    .from(suppressions)
    .where(and(inArray(suppressions.normalizedEmail, [...addresses]), isNull(suppressions.removedAt)));
  return new Map(rows.map((r) => [r.normalizedEmail, r.reason]));
}

export async function suppressionOf(dbx: DbOrTx, email: string) {
  const [row] = await dbx.select().from(suppressions).where(eq(suppressions.normalizedEmail, normalizeEmail(email))).limit(1);
  return row ?? null;
}

/** Anyone who can use Growth may, since it only ever stops mail. */
export async function addSuppression(
  db: Db,
  by: User,
  input: { email: string; note?: string | null },
): Promise<Refused | { email: string; added: boolean; reason: SuppressionReason }> {
  if (!isEmail(input.email)) return { error: "Enter an email address, like name@example.com." };
  const note = input.note?.trim() || null;
  if (note && note.length > LIMITS.note) return { error: `Keep the note under ${LIMITS.note} characters.` };
  const email = normalizeEmail(input.email);
  return db.transaction(async (tx) => {
    const added = await suppressAddresses(tx, [{ normalizedEmail: email, reason: "manual", source: by.kind === "agent" ? "agent" : "member", note, by: by.id }]);
    if (added.length === 0) {
      const live = (await liveSuppressions(tx, [email])).get(email)!;
      return { email, added: false, reason: live };
    }
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "suppression.added", targetType: "suppression", meta: { reason: "manual" } });
    return { email, added: true, reason: "manual" as const };
  });
}

/**
 * In the caller's transaction, which holds the contact's row. Fennec is asked about every entry while the link is on,
 * not only one marked as told: it may hold an earlier one, or the telling may be under way. When the mirror already
 * has Fennec's flag the address stays on the list, so nothing goes out before Fennec answers. `by` is null for the
 * reader themselves. An agent acting on its own never has Fennec take one back.
 */
export async function takeOffList(tx: DbOrTx, email: string, by: Pick<User, "id" | "email" | "kind"> | null): Promise<{ fennecHolds: boolean; asks: boolean }> {
  const on = linked();
  const asks = on && by?.kind !== "agent";
  const at = new Date();
  const [row] = await tx
    .update(suppressions)
    .set({
      removedAt: at,
      removedBy: by?.id ?? null,
      // With the link off, only what Fennec was told of is kept to be asked back once it is on again.
      fennecLiftOf: asks ? sql`${suppressions.createdAt}` : by?.kind === "agent" ? null : sql`CASE WHEN ${suppressions.fennecToldAt} IS NOT NULL THEN ${suppressions.createdAt} END`,
      fennecLiftAt: at,
      fennecLiftBy: by?.email ?? null,
      fennecLiftAnswer: null,
    })
    .where(and(eq(suppressions.normalizedEmail, email), isNull(suppressions.removedAt)))
    .returning({ email: suppressions.normalizedEmail });
  if (!row || !on) return { fennecHolds: false, asks };
  const held = await tx
    .update(suppressions)
    .set({ reason: "fennec", source: "fennec", note: null, createdAt: sql`now()`, createdBy: null, removedAt: null, removedBy: null })
    .where(
      and(
        eq(suppressions.normalizedEmail, email),
        sql`EXISTS (SELECT 1 FROM ${contacts} WHERE ${contacts.normalizedEmail} = ${email} AND ${contacts.managedBy} = 'fennec'
          AND ${contacts.fennecGoneAt} IS NULL AND ${contacts.fennecRecord}->>'unsubscribedAt' IS NOT NULL)`,
      ),
    )
    .returning({ email: suppressions.normalizedEmail });
  if (asks) await (await import("@/lib/fennec/report")).nudgeFennec(tx, "lift");
  return { fennecHolds: held.length > 0, asks };
}

/** Null when nothing does. `fennecHasNobody`: nobody in Fennec has the address, so it may be taken off here. */
export function fennecLiftOf(row: Pick<typeof suppressions.$inferSelect, "reason" | "fennecLiftOf" | "fennecLiftAnswer">): { words: string | null; fennecHasNobody: boolean } {
  if (row.reason !== "fennec" || !row.fennecLiftOf) return { words: null, fennecHasNobody: false };
  return { words: LIFT_COPY[row.fennecLiftAnswer ?? "waiting"], fennecHasNobody: row.fennecLiftAnswer === "nobody" };
}

/**
 * Only a person who can manage Growth may: a bounce or a complaint came from the address's own server or owner, so an
 * agent may never lift one. `held`: Fennec still holds it, so it is not mailed yet.
 * A person's removal also opens them to outreach again, which no other way off the list does
 * (`lib/outbound/admit.ts`). A tool's lift is a tool's change, so a live journey they now match holds them.
 */
export async function removeSuppression(db: Db, by: User, rawEmail: string, via: Via): Promise<Refused | { email: string; removed: boolean; held?: string }> {
  const email = normalizeEmail(rawEmail);
  return db.transaction(async (tx) => {
    // The contact before its entry, the order the mirror of Fennec takes them in.
    const [contact] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.normalizedEmail, email)).for("update");
    const [row] = await tx.select().from(suppressions).where(eq(suppressions.normalizedEmail, email)).for("update").limit(1);
    const live = row && !row.removedAt ? row : null;
    // An agent hears the rule that holds for every agent before the one about its level.
    if (live && (live.reason === "bounced" || live.reason === "complained") && by.kind === "agent") return { error: REFUSE.agentUnsuppress };
    if (!canManage(by)) return { error: REFUSE.unsuppress };
    if (!live) return { email, removed: false };
    const reason = live.reason;
    if (reason === "fennec") {
      const lift = fennecLiftOf(live);
      if (!lift.fennecHasNobody) return { error: lift.words ?? LIFT_COPY.fennecs };
    }
    const { fennecHolds, asks } = await takeOffList(tx, email, by);
    // By a manager's hand, and an entry that was the person's own no: outreach's record of that no goes with it.
    if (contact && reason === "unsubscribed" && by.kind !== "agent") await (await import("@/lib/outbound/agreements")).liftRefusal(tx, contact.id, by);
    const byTool = madeByTool(by, via);
    await tx.update(contacts).set({ changedByTool: byTool, mailableByToolAt: byTool ? new Date() : null }).where(eq(contacts.normalizedEmail, email));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "suppression.removed", targetType: "suppression", meta: { reason } });
    return { email, removed: true, ...(fennecHolds ? { held: asks ? LIFT_COPY.waiting : LIFT_COPY.fennecs } : {}) };
  });
}

export const SUPPRESSION_PAGE = 50;

export interface SuppressionCursor {
  at: string;
  email: string;
}

export async function listSuppressions(
  dbx: DbOrTx,
  input: { q?: string; reason?: SuppressionReason; after?: SuppressionCursor | null; before?: SuppressionCursor | null; limit?: number },
) {
  const limit = input.limit ?? SUPPRESSION_PAGE;
  const back = Boolean(input.before);
  const from = input.before ?? input.after ?? null;
  const where = [isNull(suppressions.removedAt)];
  if (input.q?.trim()) where.push(sql`${suppressions.normalizedEmail} LIKE ${`%${escapeLike(input.q.trim().toLowerCase())}%`}`);
  if (input.reason) where.push(eq(suppressions.reason, input.reason));
  if (from) {
    where.push(
      back
        ? sql`(${suppressions.createdAt}, ${suppressions.normalizedEmail}) > (${from.at}::timestamptz, ${from.email})`
        : sql`(${suppressions.createdAt}, ${suppressions.normalizedEmail}) < (${from.at}::timestamptz, ${from.email})`,
    );
  }
  const rows = await dbx
    .select({
      email: suppressions.normalizedEmail,
      reason: suppressions.reason,
      source: suppressions.source,
      note: suppressions.note,
      createdAt: suppressions.createdAt,
      fennecLiftOf: suppressions.fennecLiftOf,
      fennecLiftAnswer: suppressions.fennecLiftAnswer,
      at: sql<string>`to_char(${suppressions.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      byName: users.name,
    })
    .from(suppressions)
    .leftJoin(users, eq(users.id, suppressions.createdBy))
    .where(and(...where))
    .orderBy(...(back ? [asc(suppressions.createdAt), asc(suppressions.normalizedEmail)] : [desc(suppressions.createdAt), desc(suppressions.normalizedEmail)]))
    .limit(limit + 1);
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  if (back) page.reverse();
  const pos = (r: (typeof rows)[number] | undefined): SuppressionCursor | null => (r ? { at: r.at, email: r.email } : null);
  return {
    rows: page.map(({ at: _at, fennecLiftOf: of, fennecLiftAnswer: answer, ...r }) => ({ ...r, reasonLabel: REASON_COPY[r.reason], lift: fennecLiftOf({ reason: r.reason, fennecLiftOf: of, fennecLiftAnswer: answer }) })),
    next: back ? (from ? pos(page.at(-1)) : null) : more ? pos(page.at(-1)) : null,
    prev: back ? (more ? pos(page[0]) : null) : from ? pos(page[0]) : null,
  };
}

export async function suppressionCounts(dbx: DbOrTx): Promise<{ total: number; byReason: Partial<Record<SuppressionReason, number>> }> {
  const rows = await dbx
    .select({ reason: suppressions.reason, n: sql<number>`count(*)::int` })
    .from(suppressions)
    .where(isNull(suppressions.removedAt))
    .groupBy(suppressions.reason);
  return { total: rows.reduce((s, r) => s + r.n, 0), byReason: Object.fromEntries(rows.map((r) => [r.reason, r.n])) };
}

