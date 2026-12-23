import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import type { WhatsAppBackend, WhatsAppOutcome } from "./backend";
import { abandonWhatsApp, holdWhatsAppConnection } from "./connection";
import { whatsAppUndelivered } from "./record";
import { openWhatsAppSecret } from "./secrets";
import { whatsAppWindow } from "./window";
import { growthStepStillOn, reportToGrowth } from "@/lib/growth/whatsapp";

// Outbound WhatsApp: the worker that drains `whatsapp_deliveries`. The 24-hour window is checked again here at send
// time, because it can close while a row waits.
// Not the suite's shared job lease, on purpose: the claim is one row, in conversation order, with only one message
// per recipient in flight.

/** Backoff: 2 s doubling to 5 minutes, ±20% and never past 5 minutes, as Slack's does. */
const WHATSAPP_RETRY: RetryPolicy = { baseMs: 2_000, capMs: 5 * 60 * 1000, jitter: 0.2 };
/** A message still failing a day after it was written is dead; a customer does not want yesterday's answer. */
const DEAD_AFTER_MS = 24 * 60 * 60 * 1000;
/**
 * Not a rate limit across workers. What is guaranteed, by the `sending` check in the claim below, is that only one
 * message to a recipient is in flight, so replies cannot overtake each other.
 */
const PACE_MS = 1_000;

type Claimed = {
  id: string;
  connection_id: string;
  conversation_id: string | null;
  message_id: string | null;
  kind: "text" | "read_receipt" | "template";
  template: { name: string; language: string; category: string; variables: string[] } | null;
  growth_ref: string | null;
  fennec_contact_id: string | null;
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
 * The Meta call happens outside the claiming transaction: a row lock held across a network call would block every
 * other worker on this conversation.
 */
export async function processWhatsAppDeliveries(
  db: Database,
  backend: WhatsAppBackend,
  options: {
    worker?: string;
    limit?: number;
    growthFetch?: typeof fetch;
  } = {},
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
          k.phone_number_id, k.access_token_box, k.state as connection_state,
          d.template, d.growth_ref, d.fennec_contact_id
        from whatsapp_deliveries d
        -- 0039: a template message has no conversation yet.
        left join conversations c on c.id = d.conversation_id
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
    await attempt(
      db,
      backend,
      claimed,
      options.growthFetch,
    );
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

/** The customer's reply ends here, unsent: its row says why, and so does the conversation. Growth's templates have their own word. */
async function giveUp(db: Database, row: Claimed, state: "dead" | "cancelled", reason: string): Promise<void> {
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    if (row.conversation_id) await whatsAppUndelivered(tx, { conversationId: row.conversation_id, messageId: row.message_id, reason });
    await finish(tx, row.id, { state, lastError: reason });
  });
}

async function attempt(
  db: Database,
  backend: WhatsAppBackend,
  row: Claimed,
  growthFetch?: typeof fetch,
): Promise<void> {
  if (row.connection_state !== "active") {
    return finish(db, row.id, { state: "held", lastError: row.connection_state });
  }
  const token = row.access_token_box ? openWhatsAppSecret(row.access_token_box) : null;
  if (!token) {
    // APP_SECRET changed under a stored credential (a restore onto a new box). Held, not dead: pasting the token
    // again fixes every message waiting.
    return finish(db, row.id, { state: "held", lastError: "unreadable" });
  }
  if (row.kind === "template" && row.template) return attemptTemplate(db, backend, row, token, growthFetch);
  const body = row.body?.trim();
  if (row.kind === "text" && !body) {
    return finish(db, row.id, { state: "cancelled", lastError: "message_gone" });
  }

  // Checked again at send time: the row may have waited while the customer's 24 hours ran out, and Meta would
  // refuse it. Cancelled rather than failed — no number of retries will reopen the window.
  const window = whatsAppWindow(row.window_opened_at);
  if (!window.open) {
    return giveUp(db, row, "cancelled", "window_closed");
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
    return giveUp(db, row, "cancelled", "window_closed");
  }
  if (outcome.kind === "undeliverable" || outcome.kind === "refused") {
    return giveUp(db, row, "dead", outcome.code);
  }
  if (outcome.kind === "rate_limited") {
    // Meta's own pacing. The attempt is given back, so a rate limit does not consume the budget before dead.
    await db.execute(sql`update whatsapp_deliveries set attempts = greatest(attempts - 1, 0) where id = ${row.id}`);
    return finish(db, row.id, { state: "failed", lastError: "rate_limited", nextInMs: outcome.retryAfterMs });
  }
  // retry: a 5xx, a network failure, or `ambiguous` (a timeout Meta may have acted on).
  if (row.age_ms > DEAD_AFTER_MS) return giveUp(db, row, "dead", outcome.code);
  return finish(db, row.id, { state: "failed", lastError: outcome.code, nextInMs: backoffMs(row.attempts) });
}

/** Meta's codes for a template that is paused or disabled: the step waits until it is approved again. */
const TEMPLATE_PAUSED_CODES = new Set(["meta_132015", "meta_132016"]);

/**
 * Before each try the sender is asked whether the step is still on, because the person may have said stop while the
 * template waited. No answer sends nothing now (fail closed).
 */
async function attemptTemplate(db: Database, backend: WhatsAppBackend, row: Claimed, token: string, growthFetch?: typeof fetch): Promise<void> {
  const t = row.template!;
  if (row.growth_ref) {
    const on = await growthStepStillOn(row.growth_ref, { fetchImpl: growthFetch });
    if (on === false) return finish(db, row.id, { state: "cancelled", lastError: "growth_stopped" });
    if (on === null) {
      if (row.age_ms > DEAD_AFTER_MS) return finish(db, row.id, { state: "dead", lastError: "growth_unreachable" });
      return finish(db, row.id, { state: "failed", lastError: "growth_unreachable", nextInMs: backoffMs(row.attempts) });
    }
  }
  const outcome = await backend.sendTemplate(token, { phoneNumberId: row.phone_number_id, to: row.recipient, name: t.name, language: t.language, variables: t.variables ?? [] });
  const tell = (kind: "failed" | "template_paused", code: string) =>
    reportToGrowth(db, { key: `delivery:${row.id}:${kind}`, kind, ref: row.growth_ref, fennecContactId: row.fennec_contact_id, code, template: kind === "template_paused" ? t.name : null });
  if (outcome.kind === "ok") {
    await finish(db, row.id, { state: "sent", wamid: outcome.value.wamid, sent: true, lastError: null });
    await db.execute(sql`update whatsapp_connections set last_send_at = now(), last_error = null where id = ${row.connection_id}`);
    return;
  }
  if (outcome.kind === "token") {
    await holdWhatsAppConnection(db, row.connection_id, outcome.code);
    return finish(db, row.id, { state: "held", lastError: outcome.code });
  }
  if (outcome.kind === "rate_limited") {
    await db.execute(sql`update whatsapp_deliveries set attempts = greatest(attempts - 1, 0) where id = ${row.id}`);
    return finish(db, row.id, { state: "failed", lastError: "rate_limited", nextInMs: outcome.retryAfterMs });
  }
  if (outcome.kind === "retry" && row.age_ms <= DEAD_AFTER_MS) {
    return finish(db, row.id, { state: "failed", lastError: outcome.code, nextInMs: backoffMs(row.attempts) });
  }
  // Refused, undeliverable, or out of retries: dead here, and Growth decides what the step does.
  await finish(db, row.id, { state: "dead", lastError: outcome.code });
  await tell(TEMPLATE_PAUSED_CODES.has(outcome.code) ? "template_paused" : "failed", outcome.code);
}

export async function sweepWhatsAppDeliveries(db: Database): Promise<number> {
  await db.transaction(async (tx) => abandonWhatsApp(tx as unknown as Database,
    sql`state = 'held' and created_at < now() - ${`${DEAD_AFTER_MS / 1000} seconds`}::interval`, "window_closed"));
  const rows = await db.execute(sql`
    update whatsapp_deliveries set state = 'failed', locked_at = null, locked_by = null,
      last_error = coalesce(last_error, 'lease_expired')
    where state = 'sending' and locked_at < now() - interval '2 minutes'
    returning id`);
  return rows.length;
}
