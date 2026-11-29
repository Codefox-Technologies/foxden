/**
 * One kept event, handed to its moment in the delivery lane (H11): `library.deliver.brain.moment`.
 *
 * - **Once.** A row that is no longer `queued` is done with, so a job run twice acts once; each moment is idempotent
 *   by the event as well (its run's slot, its page's key).
 * - **Switched off since it arrived** is `skipped`, and nothing is done.
 * - **A handler that throws is tried again** by the delivery lane's own schedule (the shared retry policy and
 *   `LIBRARY_DELIVERY_ATTEMPTS`); on its last try it is `parked` with a reason an admin reads on the Brain screen,
 *   never a body or an address.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { suiteEventInbox, type SuiteEventInboxStatus } from "@/lib/db/schema";
import { CorsacError } from "@/lib/integrations/corsac/client";
import { isMoment, MomentWaits, type MomentId } from "./registry";
import { momentOn } from "./receive";
import { takeCapeCall } from "./cape";
import { fileSigned } from "./signed";
import { noteStageChange, type StageDeps } from "./stage";

export type InboxRow = typeof suiteEventInbox.$inferSelect;

/** What a moment made of one event: a status, a code, and ids only. */
export interface MomentResult {
  status: Exclude<SuiteEventInboxStatus, "queued" | "parked">;
  result: string;
  detail?: Record<string, unknown>;
}

/** What a handler may be given instead of the real thing, in a test: an identity's decision, Fennec's deal, the environment. */
export type MomentDeps = StageDeps;

export type MomentHandler = (db: Db, row: InboxRow, deps: MomentDeps) => Promise<MomentResult>;

/** One handler per event kind. */
export const HANDLERS: Record<MomentId, MomentHandler> = {
  "corsac-signed": fileSigned,
  "fennec-stage": noteStageChange,
  "cape-calls": takeCapeCall,
};

/** An error, as an admin may read it: Corsac's own title, a message this code wrote, never a URL or a body. */
function reasonOf(err: unknown): string {
  if (err instanceof CorsacError) return err.title.slice(0, 200);
  if (err instanceof MomentWaits) return err.message.slice(0, 300);
  return "Something went wrong on this Vulpes: its log has the error.";
}

async function finish(db: Db, row: InboxRow, status: Exclude<SuiteEventInboxStatus, "queued">, result: string, detail: Record<string, unknown> | null): Promise<void> {
  await db
    .update(suiteEventInbox)
    .set({ status, result, detail, finishedAt: new Date() })
    .where(and(eq(suiteEventInbox.product, row.product), eq(suiteEventInbox.eventId, row.eventId), eq(suiteEventInbox.status, "queued")));
}

export async function runMoment(db: Db, product: string, eventId: string, opts: { lastAttempt: boolean; deps?: MomentDeps } = { lastAttempt: false }): Promise<void> {
  const [row] = await db
    .update(suiteEventInbox)
    .set({ attempts: sql`${suiteEventInbox.attempts} + 1` })
    .where(and(eq(suiteEventInbox.product, product as InboxRow["product"]), eq(suiteEventInbox.eventId, eventId), eq(suiteEventInbox.status, "queued")))
    .returning();
  if (!row) return;
  if (!isMoment(row.moment)) return finish(db, row, "skipped", "unknown-moment", null);
  if (!(await momentOn(db, row.organisationId, row.moment))) return finish(db, row, "skipped", "switched-off", null);
  try {
    const done = await HANDLERS[row.moment](db, row, opts.deps ?? {});
    await finish(db, row, done.status, done.result, done.detail ?? null);
  } catch (err) {
    console.warn(`[moments] ${row.moment} ${row.product}:${row.eventId} try ${row.attempts} failed: ${err instanceof Error ? err.name : "error"}`);
    if (!opts.lastAttempt) throw err;
    await finish(db, row, "parked", "failed", { reason: reasonOf(err), attempts: row.attempts });
  }
}
