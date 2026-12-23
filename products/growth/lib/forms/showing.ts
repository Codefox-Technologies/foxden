import { randomInt } from "node:crypto";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { formShowings, type ShowingPlace } from "@/lib/db/schema";
import { GROWTH_CONTEXT_TTL_SECONDS } from "@codefox/shared/contracts/pampas-growth.ts";

/**
 * When Pampas delivers the response, the row is read as it stood when the person submitted, never at the delivery
 * (one that fails is retried for hours). Nothing a browser says at delivery is trusted: the visitor can make no id,
 * and an id of another form's showing reads as none.
 */

export const SHOWING_KEEP_MS = GROWTH_CONTEXT_TTL_SECONDS * 1000;
/** A row outlives its expiry by this long before the sweep takes it: a response submitted at the last minute may be delivered a day later. */
export const SHOWING_SWEEP_GRACE_MS = 2 * 24 * 60 * 60 * 1000;

export type ShowingRow = typeof formShowings.$inferSelect;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export const newShowingId = (): string => Array.from({ length: 22 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

export interface NewShowing {
  formId: string;
  place: ShowingPlace;
  pageId?: string | null;
  postId?: string | null;
  siteId?: string | null;
  blockId?: string | null;
  host?: string | null;
  referral?: string | null;
  visitorId?: string | null;
  gpc?: boolean;
  extras?: Record<string, string>;
  contactId?: string | null;
}

export async function recordShowing(dbx: DbOrTx, s: NewShowing, now: Date = new Date()): Promise<ShowingRow> {
  const [row] = await dbx
    .insert(formShowings)
    .values({
      id: newShowingId(),
      formId: s.formId,
      place: s.place,
      pageId: s.pageId ?? null,
      postId: s.postId ?? null,
      siteId: s.siteId ?? null,
      blockId: s.blockId ?? null,
      host: s.host ?? null,
      referral: s.referral ?? null,
      visitorId: s.visitorId ?? null,
      gpc: s.gpc === true,
      extras: s.extras ?? {},
      contactId: s.contactId ?? null,
      createdAt: now,
      expiresAt: new Date(now.getTime() + SHOWING_KEEP_MS),
    })
    .returning();
  return row!;
}

/** The showing this id names for this form, if it had not expired at `at` (the response's `submitted_at`); else null. */
export async function readShowing(dbx: DbOrTx, id: string, formId: string, at: Date): Promise<ShowingRow | null> {
  const [row] = await dbx
    .select()
    .from(formShowings)
    .where(and(eq(formShowings.id, id), eq(formShowings.formId, formId), gt(formShowings.expiresAt, at)))
    .limit(1);
  return row ?? null;
}

export function showingValues(s: ShowingRow, into: FormData = new FormData()): FormData {
  const put = (name: string, value: string | null) => {
    if (value) into.set(name, value);
  };
  put("page", s.pageId);
  put("post", s.postId);
  put("ref", s.referral);
  put("_gv", s.visitorId);
  for (const [name, value] of Object.entries(s.extras)) put(name, value);
  return into;
}

export async function sweepShowings(db: Db, now: Date = new Date()): Promise<number> {
  const gone = await db
    .delete(formShowings)
    .where(lt(formShowings.expiresAt, sql`${new Date(now.getTime() - SHOWING_SWEEP_GRACE_MS).toISOString()}::timestamptz`))
    .returning({ id: formShowings.id });
  return gone.length;
}
