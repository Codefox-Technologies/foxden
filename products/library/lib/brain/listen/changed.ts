/**
 * What a change to call notes' options does, in the transaction that saved it. Going back to shared calls
 * only forgets every Arctic call held that was not shared, as a deletion forgets one: Arctic no longer
 * tells Library when such a call changes. Never a phone call (`cape:`), whose own moment decides. Any
 * other change asks about every waiting call again; `makeSpaces` on also asks about calls filed with no
 * company that had someone from outside on them.
 */
import { and, eq, ne, notLike } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { brainCalls } from "@/lib/db/schema";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import type { ListenOptions } from "../settings";
import { ARCTIC_CALLS_JOB } from "./arctic";
import { CAPE_CALLS_LIKE } from "./cape";
import { FORGET_JOB } from "./receive";
import { askFiledWithoutCompanyAgain, askWaitingAgain } from "./sweep";

export async function listenChanged(tx: DbOrTx, organisationId: string, was: { on: boolean; options: ListenOptions }, next: { on: boolean; options: ListenOptions }, at: Date): Promise<void> {
  const calls = was.options.calls !== next.options.calls;
  if (calls) {
    await enqueueDelivery(tx, ARCTIC_CALLS_JOB, { organisationId }, { idempotencyKey: `${ARCTIC_CALLS_JOB}:${organisationId}:${at.toISOString()}` });
    if (next.options.calls === "shared") await forgetNotShared(tx, organisationId);
  }
  // Switched back on, too: a call that waited while call notes were off is filed now, within its days.
  const switchedOn = next.on && !was.on;
  const makeSpaces = next.options.makeSpaces && !was.options.makeSpaces;
  if (calls || switchedOn || makeSpaces || was.options.unmatchedSpaceId !== next.options.unmatchedSpaceId) await askWaitingAgain(tx, organisationId, at);
  if (next.on && next.options.makeSpaces && (makeSpaces || switchedOn)) await askFiledWithoutCompanyAgain(tx, organisationId, at);
}

/**
 * A filing already running records its page before the forgetting (which takes the call's lock) runs, so
 * the forgetting finds it, and the withdrawn row stops a late push from bringing the call back. A phone
 * call is not Arctic's to narrow, so it is never one of them.
 */
async function forgetNotShared(tx: DbOrTx, organisationId: string): Promise<void> {
  const held = await tx
    .update(brainCalls)
    .set({ status: "withdrawn", payload: null, contentHash: null, waitingFor: null, waitingOn: null, placeAfter: null, forgetAt: null })
    .where(and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.shared, false), notLike(brainCalls.meetingId, CAPE_CALLS_LIKE), ne(brainCalls.status, "withdrawn")))
    .returning({ meetingId: brainCalls.meetingId, emittedAt: brainCalls.emittedAt });
  for (const call of held) {
    const emittedAt = call.emittedAt.toISOString();
    await enqueueDelivery(tx, FORGET_JOB, { organisationId, meetingId: call.meetingId, emittedAt }, { idempotencyKey: `${FORGET_JOB}:${organisationId}:${call.meetingId}:${emittedAt}:not-shared` });
  }
}
