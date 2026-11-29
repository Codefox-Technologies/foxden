/**
 * Posting an outbox batch so one refused row cannot hold back the rest.
 *
 * A product's outbox is read oldest first, and a failed batch records a failure for every row in it. If Admin refuses
 * the batch because of one row's content (a payload its schema rejects), the next flush reads the same rows and fails
 * the same way, so every event behind that row waits as long as it does. Here a batch refused for its content is
 * halved until the refused rows stand alone, and the rest are posted.
 *
 * Nothing is dropped: a refused row stays pending with its failure recorded, so a growing outbox is still visible. Only
 * a refusal of the content (`isContentRefusal`) is probed; anything else (a wrong secret, a down or busy Admin, a
 * network error) is about the whole batch, so it is not split and the batch fails as one. The probing is capped per
 * flush, so a flood of refusals (Admin on another contract version, say) costs a bounded number of requests.
 */

export type SendOutcome =
  | { kind: "accepted" }
  /** The receiver refused this content. */
  | { kind: "refused"; error: string }
  /** Anything about the delivery itself: the network, the receiver being down or busy, the secret. */
  | { kind: "failed"; error: string };

export interface IsolatedResult<R> {
  accepted: R[];
  /** Groups the receiver refused for their content; once a group is down to one row, that row is the refused one. */
  refused: { rows: R[]; error: string }[];
  /** Groups not delivered for a reason about the delivery, or not tried this flush. */
  failed: { rows: R[]; error: string }[];
}

/** Requests one flush may spend finding refused rows: enough for a couple of bad rows in a full batch. */
export const PROBE_BUDGET = 16;

/** 400, 413 and 422 say "this body, not this delivery": the only statuses worth splitting a batch for. */
export function isContentRefusal(status: number): boolean {
  return status === 400 || status === 413 || status === 422;
}

export async function postIsolating<R>(
  rows: R[],
  send: (rows: R[]) => Promise<SendOutcome>,
  budget = PROBE_BUDGET,
): Promise<IsolatedResult<R>> {
  const result: IsolatedResult<R> = { accepted: [], refused: [], failed: [] };
  const queue: R[][] = [rows];
  let requests = 0;
  let down: string | null = null;

  for (let group = queue.shift(); group; group = queue.shift()) {
    // The delivery itself failed once: the rest would fail the same way, so they are not tried.
    if (down !== null) {
      result.failed.push({ rows: group, error: down });
      continue;
    }
    if (requests >= budget) {
      result.failed.push({ rows: group, error: "not tried this flush: too many refused rows to isolate at once" });
      continue;
    }
    requests++;
    const outcome = await send(group);
    if (outcome.kind === "accepted") result.accepted.push(...group);
    else if (outcome.kind === "failed") {
      down = outcome.error;
      result.failed.push({ rows: group, error: outcome.error });
    } else if (group.length === 1) result.refused.push({ rows: group, error: outcome.error });
    else {
      const half = Math.ceil(group.length / 2);
      queue.push(group.slice(0, half), group.slice(half));
    }
  }
  return result;
}
