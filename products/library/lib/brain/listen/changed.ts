/**
 * An admin changed call notes' options (H3), in the transaction that saved them (lib/brain/settings.ts
 * `setOrgBrain`):
 *
 * - **Which calls arrive** changed: Arctic is told, by a job (./arctic.ts), and every waiting call is asked about again.
 *   Back to calls shared with the organisation only, every Arctic call Library holds that was not shared is forgotten,
 *   as a deletion forgets one (Arctic's lines purged, a page only the brain wrote trashed, a person's lines kept):
 *   Library keeps only what its admin asks for, and Arctic no longer tells it when such a call changes or is deleted.
 *   Never a phone call (H14, `cape:`): it is held as not shared because Cape has no such notion, this option is about
 *   Arctic's calls, and its own moment decides whether it is filed.
 * - **The space for calls with no company** changed: every waiting call is asked about again, so one that waited for
 *   want of a space (the weekly sync) is filed there now rather than forgotten when its days run out.
 * - **Call notes switched back on:** the same, for a call that waited while they were off.
 * - **A space for a company with none switched on** (`makeSpaces`, H3b): every waiting call is asked about again, so
 *   one that waits for its company's space is filed in a space made for it; and so is every call filed in the space for
 *   calls with no company that had someone from outside on it, so it moves to its company's space
 *   (`askFiledWithoutCompanyAgain`, ./sweep.ts).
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
 * Every Arctic call held that was not shared with the organisation is withdrawn and forgotten, a waiting one too (a
 * phone call is held as not shared too, and is not Arctic's to narrow, so it is never one of them): a filing
 * already running for it records its page before the forgetting (which takes the call's lock) runs, so the forgetting
 * finds it, and the withdrawn row stops a late push from bringing the call back.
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
