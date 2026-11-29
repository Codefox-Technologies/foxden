import { driverConfig } from "@/lib/driver/config";

/**
 * Review EA A1 — what a provider READ of a joining member may prove, in one
 * place.
 *
 * Decided (no ruling needed): a read that finds the member in its room while
 * the join's operation is still inside its effect deadline is the same
 * evidence the `member.joined` callback is, and applies the same steps
 * (`effectJoin`, via `JOIN.settle` in `lib/executor/reconcile.ts`). That is the
 * takeover inventory after a crash: no OP-2 exception is involved.
 *
 * FOUNDER'S RULING, (the OP-2 exception the builder asked for, F3;
 * mirrors G2 for hold): a participant read from the provider is proof of the
 * join also AFTER the join deadline — the agent is in the room, so the call is
 * theirs. Two things follow together:
 *  - `JOIN.settle` effects a join found by the RN-8 read after its deadline
 *    (the step-1 read lands ~1 s after the 62 s deadline), with the operation
 *    moving `failed` → `effected` on that evidence; the caller's visit is
 *    answered, so they are never redirected to voicemail, and the real
 *    callback arriving later takes the idempotent "already effected" branch,
 *    so the agent's leg is never ended as a late join;
 *  - max wait (`timeOutVisit`) keeps holding while such a join is `uncertain`
 *    (not only while it is still timely), within the same 90 s bound, so the
 *    read has the time to land. A join no read ever confirms still ends in
 *    voicemail at max wait + grace + 90 s.
 *
 * Only a driver whose reconciler reads a join (`JOIN_READ_DRIVERS`) is
 * affected. Full review I-1: that is both drivers now. Twilio
 * was parked when this was written and read no join, so a caller whose one
 * `participant-join` callback was lost (Twilio, like Telnyx, posts a status
 * callback once) stayed `uncertain` for good — never offered, and stranded at
 * max wait. Twilio became a full second line; its
 * `fetchParticipant` serves the same lookup.
 */
export const JOIN_READ_EFFECTS_AFTER_DEADLINE = true;

/** The drivers whose RN-8 schedule and takeover inventory read a document join (`DRIVER_RECONCILERS`). */
export const JOIN_READ_DRIVERS: readonly string[] = ["telnyx", "twilio"];

/** The ruling, on this instance's driver. */
export const joinReadEffectsAfterDeadline = () => JOIN_READ_EFFECTS_AFTER_DEADLINE && JOIN_READ_DRIVERS.includes(driverConfig().id);

/** MW-6 extended (review EA A1): how long past max wait + grace an unconfirmed agent join may hold the caller's visit. */
export const JOIN_CONFIRM_BOUND_SECONDS = 90;
