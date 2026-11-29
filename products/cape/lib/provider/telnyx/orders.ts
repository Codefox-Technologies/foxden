import { and, desc, eq, inArray, isNull, lt, or, sql as dsql } from "drizzle-orm";
import { logAccess } from "@/lib/admin/access-log";
import { upsertProviderNumber } from "@/lib/admin/provider-number";
import { db, sql } from "@/lib/db/client";
import { numberOrders } from "@/lib/db/schema/provider";
import { newId } from "@/lib/ids";
import type { TelnyxApi } from "@/lib/driver/telnyx/api";
import { attachNumber, findAccountNumber, orderState, readOrder, type Offer, type ProviderOrder } from "./numbers";

/**
 * Number orders (stage 6 B3): the row an admin's confirmed purchase leaves, and
 * the background pass that follows it to an end. The pass runs beside the
 * engine's tick on the worker's bound account; a `pending` order is asked about
 * every 15 s, one waiting on requirements every 10 min (a person at Telnyx
 * vets them). An active number is read back on the TeXML app — attached, with
 * read-back, if Telnyx did not assign it at purchase — and gets its `numbers`
 * row for the client the admin chose.
 */
export type OrderRow = typeof numberOrders.$inferSelect;
export interface OrderView { id: string; e164: string; state: OrderRow["state"]; detail: string | null; upfrontCost: string; monthlyCost: string; currency: string;
  numberId: string | null; createdAt: string; checkedAt: string | null }
const view = (r: OrderRow): OrderView => ({ id: r.id, e164: r.e164, state: r.state, detail: r.detail, upfrontCost: r.upfrontCost, monthlyCost: r.monthlyCost,
  currency: r.currency, numberId: r.numberId, createdAt: r.createdAt.toISOString(), checkedAt: r.checkedAt?.toISOString() ?? null });

export async function listOrders(limit = 20): Promise<OrderView[]> {
  return (await db.select().from(numberOrders).orderBy(desc(numberOrders.createdAt)).limit(limit)).map(view);
}

/** The order Telnyx accepted, recorded with its access-log row in one transaction. */
export async function recordOrder(actor: { userId: string; req: Request }, input: { order: ProviderOrder; offer: Offer; tenantId: string; clientId: string }): Promise<OrderView> {
  const { state, detail } = orderState(input.order);
  return db.transaction(async tx => {
    const [row] = await tx.insert(numberOrders).values({ id: newId("nor"), providerOrderId: input.order.id, e164: input.offer.e164, tenantId: input.tenantId,
      clientId: input.clientId, state, detail, upfrontCost: input.offer.upfrontCost, monthlyCost: input.offer.monthlyCost, currency: input.offer.currency,
      orderedBy: actor.userId, checkedAt: new Date() }).returning();
    await logAccess(tx, { userId: actor.userId, action: "admin.provider.number_order", subject: `number:${input.offer.e164}`, req: actor.req,
      detail: { order: row.id, state, upfrontCost: input.offer.upfrontCost, monthlyCost: input.offer.monthlyCost, currency: input.offer.currency, clientId: input.clientId } });
    return view(row);
  });
}

const PENDING_EVERY_MS = 15_000, REQUIREMENTS_EVERY_MS = 10 * 60_000;

/** One pass: each open order that is due, asked about once. Stops between orders when `stopped()`. */
export async function pollNumberOrders(api: TelnyxApi, appId: string, opts: { stopped?: () => boolean; now?: Date } = {}): Promise<{ checked: number; settled: number }> {
  const now = opts.now ?? new Date();
  const due = await db.select().from(numberOrders).where(or(
    and(eq(numberOrders.state, "pending"), or(isNull(numberOrders.checkedAt), lt(numberOrders.checkedAt, new Date(now.getTime() - PENDING_EVERY_MS)))),
    and(eq(numberOrders.state, "requirements_needed"), or(isNull(numberOrders.checkedAt), lt(numberOrders.checkedAt, new Date(now.getTime() - REQUIREMENTS_EVERY_MS))))))
    .orderBy(numberOrders.createdAt).limit(10);
  let checked = 0, settled = 0;
  for (const order of due) {
    if (opts.stopped?.()) break;
    checked++;
    const { state, detail } = orderState(await readOrder(api, order.providerOrderId));
    let numberId: string | null = null;
    if (state === "active") {
      // Assigned at purchase; proven by the read, and attached (read back) if Telnyx did not.
      const number = await findAccountNumber(api, order.e164);
      if (!number) continue; // ordered and successful, but not on the account yet: asked again next time
      // The admin bought it for this app, so it moves here whatever it was put on.
      if (number.connection_id !== appId) await attachNumber(api, appId, number, true);
      const upserted = await upsertProviderNumber(sql, { e164: order.e164, driver: "telnyx", clientId: order.clientId });
      numberId = "row" in upserted ? upserted.row.id : null;
    }
    if (state !== order.state) settled++;
    await db.update(numberOrders).set({ state, detail, checkedAt: new Date(), updatedAt: dsql`now()`, ...(numberId ? { numberId } : {}) })
      .where(and(eq(numberOrders.id, order.id), inArray(numberOrders.state, ["pending", "requirements_needed"])));
  }
  return { checked, settled };
}
