import { and, eq, sql as dsql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { activities, contacts, deals } from "@/db/schema";
import { callableNumbers, type CallableField } from "@/modules/calls/click-to-call";
import { documentSettled, viewTarget } from "./push";
import { isRingingRow, viewKeysOf } from "./read";

/**
 * The one automatic call a "they opened it" notification may place (play 15).
 *
 * Its Call button opens the deal told to dial, and on an instance that calls
 * through CloudTalk's API that rings the customer with no further tap. A side
 * effect reached by a URL has to be guarded where the URL cannot reach, so every
 * rule is checked here, on the server, at the moment the button is pressed:
 *
 *  - it names a real view, on an open deal;
 *  - the person pressing it owns that deal, is who the pop-up goes to on a deal
 *    nobody owns (`viewTarget`), or is an admin. A link forwarded to a colleague
 *    does not dial on their phone;
 *  - the document is still unsigned — a notification tapped an hour late must
 *    not chase a customer who has signed since;
 *  - and it has not dialled before: the view is stamped `dialedAt` in the same
 *    statement that checks it, so a reload, a restored address bar, a second tab
 *    or a second device all find it spent.
 *
 * Anything refused still leaves the page's own call buttons — a person choosing
 * to ring is never what this stops.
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
  // Outside any transaction: for Fennec's paper this may ask Corsac, and a
  // network call must not hold a row lock open.
  const settled = await documentSettled(db, { ...viewKeysOf(p), paperId: text(p.paperId) });
  if (settled) return { ok: false, reason: "signed" };

  const [best] = callableNumbers(view);
  if (!best) return { ok: false, reason: "no_number" };

  const stamped = await db
    .update(activities)
    .set({ payload: dsql`${activities.payload} || ${JSON.stringify({ dialedAt: now.toISOString(), dialedBy: input.userId })}::jsonb` })
    .where(and(eq(activities.id, input.viewId), dsql`${activities.payload}->>'dialedAt' IS NULL`))
    .returning({ id: activities.id });
  if (stamped.length === 0) return { ok: false, reason: "already" };
  return { ok: true, contactId: view.contactId, field: best.field };
}
