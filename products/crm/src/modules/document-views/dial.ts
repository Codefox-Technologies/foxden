import { and, eq, sql as dsql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { activities, contacts, deals } from "@/db/schema";
import { blockedNumbers } from "@/modules/calls/blocked-numbers";
import { callableNumbers, type CallableField } from "@/modules/calls/click-to-call";
import { documentSettled, viewTarget } from "./push";
import { isRingingRow, viewKeysOf } from "./read";

/**
 * The Call button is a URL that can ring a customer with no further tap, so every rule is checked here,
 * when it is pressed: a real view on an open deal; pressed by the deal's owner, whoever the pop-up goes to
 * on an unowned deal (`viewTarget`), or an admin; the document still unsigned; and not dialled before.
 * `dialedAt` is stamped in the same statement that checks it, so a reload or a second device finds it
 * spent. A refusal never removes the page's own call buttons.
 */
export type DialClaim =
  | { ok: true; contactId: string; field: CallableField }
  | { ok: false; reason: "no_view" | "closed" | "not_yours" | "signed" | "already" | "no_number" };

export async function claimDial(
  db: DbOrTx,
  input: { viewId: string; userId: string; role: string },
  now = new Date(),
): Promise<DialClaim> {
  const [view] = await db
    .select({
      payload: activities.payload,
      contactId: activities.contactId,
      dealId: deals.id,
      dealStatus: deals.status,
      ownerId: deals.ownerId,
      phone: contacts.phone,
      directPhone: contacts.directPhone,
      hqPhone: contacts.hqPhone,
      doNotCall: contacts.doNotCall,
    })
    .from(activities)
    .innerJoin(deals, eq(deals.id, activities.dealId))
    .innerJoin(contacts, eq(contacts.id, activities.contactId))
    .where(and(eq(activities.id, input.viewId), isRingingRow()))
    .limit(1);
  if (!view?.contactId) return { ok: false, reason: "no_view" };
  if (view.dealStatus !== "open") return { ok: false, reason: "closed" };
  if (
    view.ownerId !== input.userId &&
    input.role !== "admin" &&
    !(await viewTarget(db, view.dealId)).includes(input.userId)
  ) {
    return { ok: false, reason: "not_yours" };
  }

  const p = (view.payload ?? {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);
  // Outside any transaction: this may ask Corsac, and a network call must not hold a row lock open.
  const settled = await documentSettled(db, { ...viewKeysOf(p), paperId: text(p.paperId) });
  if (settled) return { ok: false, reason: "signed" };

  const [best] = callableNumbers(view, await blockedNumbers(db, [view.phone, view.directPhone, view.hqPhone]));
  if (!best) return { ok: false, reason: "no_number" };

  const stamped = await db
    .update(activities)
    .set({ payload: dsql`${activities.payload} || ${JSON.stringify({ dialedAt: now.toISOString(), dialedBy: input.userId })}::jsonb` })
    .where(and(eq(activities.id, input.viewId), dsql`${activities.payload}->>'dialedAt' IS NULL`))
    .returning({ id: activities.id });
  if (stamped.length === 0) return { ok: false, reason: "already" };
  return { ok: true, contactId: view.contactId, field: best.field };
}
