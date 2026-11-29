import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import { sql } from "drizzle-orm";
import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import { notFound } from "@/lib/domain/access";
import { AppError } from "@/lib/errors";
import type { WhatsAppBackend, WhatsAppOutcome } from "./backend";
import { holdWhatsAppConnection, requireWhatsAppAdmin } from "./connection";
import { openWhatsAppSecret } from "./secrets";
import { whatsAppWindow } from "./window";

// Outbound WhatsApp: the worker that drains `whatsapp_deliveries`.
//
// Shaped like `lib/slack/outbox.ts` — claim with `for update skip locked`, send, then write the outcome — so several
// workers are safe and the two connectors read the same. What is different is the window: Meta's permission to send
// expires, so the check is made again here at send time and not only when the row was written.
//
// Not the suite's shared job lease (`@codefox/shared/jobs/outbox.ts`) for the reason Slack's is not: the claim is
// one row, in conversation order, with only one message per recipient in flight, which a `job_outbox` lease cannot
// say. The retry schedule is the shared one.

/** Backoff: 2 s doubling to 5 minutes, ±20% and never past 5 minutes, as Slack's does. */
const WHATSAPP_RETRY: RetryPolicy = { baseMs: 2_000, capMs: 5 * 60 * 1000, jitter: 0.2 };
/** A message still failing a day after it was written is dead; a customer does not want yesterday's answer. */
const DEAD_AFTER_MS = 24 * 60 * 60 * 1000;
/**
 * The gap one worker leaves between two sends in the same turn.
 *
 * Deliberately NOT a claim about rate across workers, which is what an earlier version of this comment said and
 * the code never did: with two workers, one finishing frees the recipient and the other can claim immediately.
 * What IS guaranteed, by the `sending` check in the claim below, is that **only one message to a recipient is ever
 * in flight** — so their replies cannot overtake each other, which is the property that matters to a person reading
 * a conversation on their phone. Meta's own ceiling for a business number is far above anything this produces.
 */
const PACE_MS = 1_000;

type Claimed = {
  id: string;
  connection_id: string;
  conversation_id: string;
  message_id: string | null;
  kind: "text" | "read_receipt";
  recipient: string;
  attempts: number;
  age_ms: number;
  body: string | null;
  window_opened_at: Date | string | null;
  phone_number_id: string;
  access_token_box: string | null;
  connection_state: string;
};

/** `attempts` as claimed, before this failure; the jitter keeps a batch that failed together from coming back together. */
function backoffMs(attempts: number): number {
  return retryDelayMs(WHATSAPP_RETRY, attempts + 1);
}

/**
 * Send up to `limit` due messages. Returns how many were attempted.
 *
 * One transaction claims a row and marks it `sending`; the Meta call happens outside it, and a second transaction
 * writes the outcome. Holding a row lock across a network call would block every other worker on this conversation
 * for as long as Meta takes.
 */
export async function processWhatsAppDeliveries(
  db: Database,
  backend: WhatsAppBackend,
  options: { worker?: string; limit?: number } = {},
): Promise<number> {
  const worker = options.worker ?? "worker";
  let handled = 0;

  for (let i = 0; i < (options.limit ?? 10); i++) {
    // Paced before the next claim rather than after each attempt, so a worker that has just sent its only due
    // message does not hold the loop for a second on its way out — which, at a limit of ten, was up to ten
    // seconds of a turn spent waiting for work that had already been done.
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, PACE_MS));
    const claimed = await db.transaction(async (transaction) => {
      const tx = transaction as unknown as Database;
      const rows = await tx.execute(sql`
        select d.id, d.connection_id, d.conversation_id, d.message_id, d.kind, d.recipient, d.attempts,
          extract(epoch from (now() - d.created_at)) * 1000 as age_ms,
          m.body, c.whatsapp_window_opened_at as window_opened_at,
          k.phone_number_id, k.access_token_box, k.state as connection_state
        from whatsapp_deliveries d
        join conversations c on c.id = d.conversation_id
        join whatsapp_connections k on k.id = d.connection_id
        left join messages m on m.id = d.message_id
        where d.state in ('pending', 'failed') and d.next_attempt_at <= now()
          -- One message to a recipient in flight at a time, across every worker, so two replies cannot overtake
          -- each other. The 30-second bound releases a recipient whose worker died mid-send; the sweep is what
          -- returns that row itself to the queue. (No backticks in here: this is inside a sql template literal.)
          and not exists (
            select 1 from whatsapp_deliveries p
            where p.recipient = d.recipient and p.state = 'sending'
              and p.locked_at > now() - interval '30 seconds'
          )
        order by d.seq
        limit 1
        for update of d skip locked`);
      const row = rows[0] as Claimed | undefined;
      if (!row) return null;
      await tx.execute(sql`
        update whatsapp_deliveries set state = 'sending', locked_at = now(), locked_by = ${worker},
          attempts = attempts + 1
        where id = ${row.id}`);
      return row;
    });
    if (!claimed) break;
    handled++;
    await attempt(db, backend, claimed);
  }
  return handled;
}

async function finish(
  db: Database,
  id: string,
  patch: { state: string; lastError?: string | null; wamid?: string; nextInMs?: number; sent?: boolean },
): Promise<void> {
  await db.execute(sql`
    update whatsapp_deliveries set state = ${patch.state},
      last_error = ${patch.lastError ?? null},
      ${patch.wamid ? sql`wamid = ${patch.wamid}, delivery_state = 'sent',` : sql.empty()}
      ${patch.sent ? sql`sent_at = now(),` : sql.empty()}
      next_attempt_at = ${patch.nextInMs ? sql`now() + ${`${Math.round(patch.nextInMs / 1000)} seconds`}::interval` : sql`next_attempt_at`},
      locked_at = null, locked_by = null
    where id = ${id}`);
}

async function attempt(db: Database, backend: WhatsAppBackend, row: Claimed): Promise<void> {
  if (row.connection_state !== "active") {
    return finish(db, row.id, { state: "held", lastError: row.connection_state });
  }
  const token = row.access_token_box ? openWhatsAppSecret(row.access_token_box) : null;
  if (!token) {
    // APP_SECRET changed under a stored credential (a restore onto a new box). Held, not dead: pasting the token
    // again fixes every message waiting.
    return finish(db, row.id, { state: "held", lastError: "unreadable" });
  }
  const body = row.body?.trim();
  if (row.kind === "text" && !body) {
    return finish(db, row.id, { state: "cancelled", lastError: "message_gone" });
  }

  // Checked again at send time: the row may have waited while the customer's 24 hours ran out, and Meta would
  // refuse it. Cancelled rather than failed — no number of retries will reopen the window.
  const window = whatsAppWindow(row.window_opened_at);
  if (!window.open) {
    return finish(db, row.id, { state: "cancelled", lastError: "window_closed" });
  }

  const outcome: WhatsAppOutcome<{ wamid: string }> = await backend.sendText(token, {
    phoneNumberId: row.phone_number_id,
    to: row.recipient,
    body: body!,
  });

  if (outcome.kind === "ok") {
    await finish(db, row.id, { state: "sent", wamid: outcome.value.wamid, sent: true, lastError: null });
    await db.execute(sql`update whatsapp_connections set last_send_at = now(), last_error = null where id = ${row.connection_id}`);
    return;
  }
  if (outcome.kind === "token") {
    // Everything waiting is held, and Settings says the token needs replacing: hammering Meta with a dead token
    // is how an app gets rate-limited on top of being broken.
    await holdWhatsAppConnection(db, row.connection_id, outcome.code);
    return finish(db, row.id, { state: "held", lastError: outcome.code });
  }
  if (outcome.kind === "window") {
    return finish(db, row.id, { state: "cancelled", lastError: outcome.code });
  }
  if (outcome.kind === "undeliverable" || outcome.kind === "refused") {
    return finish(db, row.id, { state: "dead", lastError: outcome.code });
  }
  if (outcome.kind === "rate_limited") {
    // Meta's own pacing. The attempt is given back, so a rate limit does not consume the budget before dead.
    await db.execute(sql`update whatsapp_deliveries set attempts = greatest(attempts - 1, 0) where id = ${row.id}`);
    return finish(db, row.id, { state: "failed", lastError: "rate_limited", nextInMs: outcome.retryAfterMs });
  }
  // retry: a 5xx, a network failure, or `ambiguous` (a timeout Meta may have acted on).
  if (row.age_ms > DEAD_AFTER_MS) {
    return finish(db, row.id, { state: "dead", lastError: outcome.code });
  }
  return finish(db, row.id, { state: "failed", lastError: outcome.code, nextInMs: backoffMs(row.attempts) });
}

// ───── What an operator (or a tool) can do to the queue ─────
//
// Beside the worker on purpose: the two have to agree about which states mean what, and a retry that set a state
// the worker does not claim would sit in the queue for ever. Administrators only, through the connector's one role
// check (`requireWhatsAppAdmin`).

export type WhatsAppDeliveryView = {
  id: string;
  conversationId: string;
  kind: string;
  state: string;
  attempts: number;
  /** Meta's own report about a message it accepted: sent, delivered, read or failed. */
  deliveryState: string | null;
  /** A code, never Meta's prose: `window_closed`, `unreadable`, `discarded`, `meta_131047`. */
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
  nextAttemptAt: string | null;
};

type DeliveryRow = {
  id: string; conversation_id: string; kind: string; state: string; attempts: number;
  delivery_state: string | null; last_error: string | null;
  created_at: Date | string; sent_at: Date | string | null; next_attempt_at: Date | string | null;
};

const iso = (value: Date | string | null | undefined): string | null => (value ? new Date(value).toISOString() : null);

function deliveryView(row: DeliveryRow): WhatsAppDeliveryView {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    kind: row.kind,
    state: row.state,
    attempts: Number(row.attempts),
    deliveryState: row.delivery_state,
    lastError: row.last_error,
    createdAt: iso(row.created_at)!,
    sentAt: iso(row.sent_at),
    // Only a row that is actually waiting has a next attempt; for the rest the column is just where it last was.
    nextAttemptAt: row.state === "pending" || row.state === "failed" ? iso(row.next_attempt_at) : null,
  };
}

const DELIVERY_COLUMNS = sql`id, conversation_id, kind, state, attempts, delivery_state, last_error, created_at, sent_at, next_attempt_at`;

/** The most recent deliveries, newest first. No recipient number: `conversationId` already says whose it is. */
export async function listWhatsAppDeliveries(db: Database, actor: StaffUser, limit = 50): Promise<WhatsAppDeliveryView[]> {
  await requireWhatsAppAdmin(db, actor);
  const rows = await db.execute(sql`select ${DELIVERY_COLUMNS} from whatsapp_deliveries order by seq desc limit ${limit}`);
  return (rows as unknown as DeliveryRow[]).map(deliveryView);
}

/**
 * Retry a delivery now, or discard it so it is never sent.
 *
 * `expectedState` rather than a revision, which these rows do not carry: it is the row's own version, and it is
 * what stops a caller acting on a delivery that has moved since it read the list — a `failed` row the worker has
 * since sent must not be "retried" into a second message on a customer's phone.
 *
 * A retry does not promise a send. The worker checks the 24-hour window again when it gets there, and cancels a
 * message whose window closed while it waited; a retry of a reply nobody can send any more is honest about that
 * rather than refused here, where the window might still be open.
 */
export async function actOnWhatsAppDelivery(
  db: Database,
  actor: StaffUser,
  input: { id: string; expectedState: string; action: "retry" | "discard" },
): Promise<WhatsAppDeliveryView> {
  await requireWhatsAppAdmin(db, actor);
  const retryable = ["failed", "held", "dead"];
  const discardable = ["pending", "failed", "held", "dead"];
  const allowed = input.action === "retry" ? retryable : discardable;
  if (!allowed.includes(input.expectedState)) {
    throw new AppError("whatsapp_delivery_state", 409, `A delivery can be ${input.action === "retry" ? "retried" : "discarded"} while it is ${allowed.join(", ")}.`);
  }
  const changed = input.action === "retry"
    ? await db.execute(sql`
        update whatsapp_deliveries set state = 'pending', next_attempt_at = clock_timestamp(), locked_at = null, locked_by = null
        where id = ${input.id} and state = ${input.expectedState} returning ${DELIVERY_COLUMNS}`)
    : await db.execute(sql`
        update whatsapp_deliveries set state = 'cancelled', last_error = 'discarded', locked_at = null, locked_by = null
        where id = ${input.id} and state = ${input.expectedState} returning ${DELIVERY_COLUMNS}`);
  if (!changed[0]) {
    const exists = await db.execute(sql`select state from whatsapp_deliveries where id = ${input.id}`);
    if (!exists[0]) throw notFound();
    throw new AppError("whatsapp_delivery_changed", 409, `This delivery is now ${String(exists[0].state)}. Read it again before acting on it.`);
  }
  return deliveryView(changed[0] as unknown as DeliveryRow);
}

/** Returns a lease that outlived its worker to the queue. Run on the worker's sweep, as Slack's is. */
export async function sweepWhatsAppDeliveries(db: Database): Promise<number> {
  const rows = await db.execute(sql`
    update whatsapp_deliveries set state = 'failed', locked_at = null, locked_by = null,
      last_error = coalesce(last_error, 'lease_expired')
    where state = 'sending' and locked_at < now() - interval '2 minutes'
    returning id`);
  return rows.length;
}
