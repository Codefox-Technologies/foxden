import { randomUUID } from "node:crypto";
import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import {
  WHATSAPP_US_MARKETING_WORDS,
  type CulpeoWhatsAppEventKind,
  type GrowthWhatsAppSend,
  type GrowthWhatsAppSendResponse,
  type GrowthWhatsAppTemplatesResponse,
} from "@codefox/shared/contracts/growth-culpeo.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { stepActive, whatsAppHeard } from "@codefox/shared/suite/growth-messages.ts";
import { sql } from "drizzle-orm";
import { growthPeer } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { fennecNumbers } from "@/lib/fennec";
import type { WhatsAppBackend } from "@/lib/whatsapp/backend";
import { liveWhatsAppConnection, whatsAppToken } from "@/lib/whatsapp/connection";

/**
 * Growth's outreach and this product's WhatsApp number (Growth's B6; `@codefox/shared/contracts/growth-culpeo.ts`).
 *
 * - `sendForGrowth`: an approved template to a Fennec contact, queued in the same outbox as every WhatsApp message, once
 *   per Growth reference. The number is read from Fennec by id, never taken from Growth. Refused in words: no WhatsApp
 *   connected, Fennec not answering, no number, and Meta's own rule that a marketing template is not delivered to a
 *   United States number.
 * - `templatesForGrowth`: the business account's approved templates.
 * - `reportToGrowth`: what came back (they wrote, opted out, a template went, was read or failed, a template was paused,
 *   they agreed), kept until `deliverGrowthReports` has told Growth, signed, once per key.
 * - `growthStepStillOn`: asked by the outbox before each try at a Growth template; only a yes sends it.
 */

type Refusal = Extract<GrowthWhatsAppSendResponse, { ok: false }>;
const refuse = (reason: string, words: string): Refusal => ({ ok: false, reason, words });

export const GROWTH_WHATSAPP_WORDS = {
  notConnected: "WhatsApp is not connected in Culpeo, so nothing can be sent from its number.",
  fennecDown: "Culpeo could not read this person's number from Fennec just now.",
  noNumber: "Fennec has no mobile number for this person, and WhatsApp goes only to a mobile.",
  noAccount: "Culpeo's WhatsApp connection does not name its business account, so its templates cannot be read.",
} as const;

/** One template for Growth: queued once per reference, the number read from Fennec. */
export async function sendForGrowth(db: Database, input: GrowthWhatsAppSend, opts: { fetchImpl?: typeof fetch } = {}): Promise<GrowthWhatsAppSendResponse> {
  const key = `growth:${input.ref}`;
  const [had] = (await db.execute(sql`select id, state from whatsapp_deliveries where dedupe_key = ${key}`)) as unknown as Array<{ id: string; state: string }>;
  // A replay says where the delivery stands: a cancelled or dead one never went, and Growth must not count it sent.
  if (had) return { ok: true, deliveryId: had.id, replay: true, delivery: deliveryStanding(had.state) };
  const connection = await liveWhatsAppConnection(db);
  if (!connection) return refuse("not_connected", GROWTH_WHATSAPP_WORDS.notConnected);
  const fennec = await fennecNumbers(input.fennecContactId, opts);
  if (!fennec) return refuse("fennec_unreachable", GROWTH_WHATSAPP_WORDS.fennecDown);
  // A mobile only: a direct line or a switchboard is no WhatsApp number of the person's.
  const number = fennec.found ? fennec.numbers.find((n) => n.label === "Mobile")?.e164 : undefined;
  if (!number) return refuse("no_number", GROWTH_WHATSAPP_WORDS.noNumber);
  // Meta's rule, not ours: marketing templates are not delivered to United States numbers.
  if (number.startsWith("+1") && input.template.category === "MARKETING") return refuse("us_marketing", WHATSAPP_US_MARKETING_WORDS);
  const id = randomUUID();
  const inserted = (await db.execute(sql`
    insert into whatsapp_deliveries (id, connection_id, kind, recipient, template, growth_ref, fennec_contact_id, dedupe_key)
    values (${id}, ${connection.id}, 'template', ${number.slice(1)},
      ${JSON.stringify({ name: input.template.name, language: input.template.language, category: input.template.category, variables: input.variables })}::jsonb,
      ${input.ref}, ${input.fennecContactId}, ${key})
    on conflict (dedupe_key) do nothing returning id`)) as unknown as Array<{ id: string }>;
  if (inserted[0]) return { ok: true, deliveryId: id, replay: false };
  const [again] = (await db.execute(sql`select id, state from whatsapp_deliveries where dedupe_key = ${key}`)) as unknown as Array<{ id: string; state: string }>;
  return { ok: true, deliveryId: again!.id, replay: true, delivery: deliveryStanding(again!.state) };
}

/** The outbox's state as Growth reads it: sent, cancelled, dead, or still to go (pending, sending, failed, held). */
function deliveryStanding(state: string): "waiting" | "sent" | "cancelled" | "dead" {
  return state === "sent" || state === "cancelled" || state === "dead" ? state : "waiting";
}

/** The approved templates of the connected business account. */
export async function templatesForGrowth(db: Database, backend: WhatsAppBackend): Promise<GrowthWhatsAppTemplatesResponse> {
  const connection = await liveWhatsAppConnection(db);
  const token = connection ? whatsAppToken(connection) : null;
  if (!connection || !token) return { ok: false, reason: "not_connected", words: GROWTH_WHATSAPP_WORDS.notConnected };
  if (!connection.waba_id) return { ok: false, reason: "no_account", words: GROWTH_WHATSAPP_WORDS.noAccount };
  const outcome = await backend.templates(token, connection.waba_id);
  if (outcome.kind !== "ok") return { ok: false, reason: outcome.kind, words: GROWTH_WHATSAPP_WORDS.notConnected };
  const categories = new Set(["MARKETING", "UTILITY", "AUTHENTICATION"]);
  return { ok: true, templates: outcome.value.filter((t) => categories.has(t.category)) as never };
}

/** Kept for Growth, once per key, in the caller's transaction. */
export async function reportToGrowth(
  tx: Database,
  input: { key: string; kind: CulpeoWhatsAppEventKind; ref?: string | null; fennecContactId?: string | null; code?: string | null; template?: string | null },
): Promise<void> {
  await tx.execute(sql`
    insert into growth_whatsapp_reports (id, dedupe_key, kind, growth_ref, fennec_contact_id, code, template)
    values (${randomUUID()}, ${input.key}, ${input.kind}, ${input.ref ?? null}, ${input.fennecContactId ?? null}, ${input.code ?? null}, ${input.template ?? null})
    on conflict (dedupe_key) do nothing`);
}

/** A report still failing a day after it was written is given up: Growth's own reads catch up with the person. */
const DEAD_AFTER_MS = 24 * 60 * 60 * 1000;
const REPORT_RETRY: RetryPolicy = { baseMs: 5_000, capMs: 10 * 60 * 1000, jitter: 0.2 };

type Report = { id: string; dedupe_key: string; kind: CulpeoWhatsAppEventKind; growth_ref: string | null; fennec_contact_id: string | null; code: string | null; template: string | null; attempts: number; age_ms: number; created_at: Date | string };

/** Tell Growth what is waiting, oldest first. Returns how many went. */
export async function deliverGrowthReports(db: Database, opts: { fetchImpl?: typeof fetch; limit?: number } = {}): Promise<number> {
  const peer = growthPeer();
  if (!peer) return 0;
  const due = (await db.execute(sql`
    select id, dedupe_key, kind, growth_ref, fennec_contact_id, code, template, attempts, created_at,
      extract(epoch from (now() - created_at)) * 1000 as age_ms
    from growth_whatsapp_reports where state = 'pending' and next_attempt_at <= now()
    order by created_at, id limit ${opts.limit ?? 50}`)) as unknown as Report[];
  let sent = 0;
  for (const r of due) {
    const report = { key: r.dedupe_key, kind: r.kind, ref: r.growth_ref, fennecContactId: r.fennec_contact_id, code: r.code, template: r.template, at: new Date(r.created_at).toISOString() };
    const res = await askPeer(whatsAppHeard, report, { from: "communications", to: "growth", peer, timeoutMs: 10_000, fetchImpl: opts.fetchImpl });
    const ok = res.ok;
    // A signed report Growth read and refused (400): a Growth from before this kind (`read`, 0040). Asking again
    // changes nothing, so it is given up at once rather than tried for a day.
    const refused = !res.ok && res.why === "status" && res.status === 400;
    if (ok) {
      await db.execute(sql`update growth_whatsapp_reports set state = 'sent', sent_at = now(), attempts = attempts + 1 where id = ${r.id}`);
      sent++;
    } else if (refused || Number(r.age_ms) > DEAD_AFTER_MS) {
      await db.execute(sql`update growth_whatsapp_reports set state = 'dead', attempts = attempts + 1 where id = ${r.id}`);
    } else {
      const wait = retryDelayMs(REPORT_RETRY, Number(r.attempts) + 1);
      await db.execute(sql`update growth_whatsapp_reports set attempts = attempts + 1,
        next_attempt_at = now() + ${`${Math.round(wait / 1000)} seconds`}::interval where id = ${r.id}`);
    }
  }
  return sent;
}

/**
 * Growth's answer before each try at one of its templates (`step.active`): true while the step is still on, false
 * when Growth says it is not, null when Growth is not linked or did not answer (the caller sends nothing: fail closed).
 */
export async function growthStepStillOn(ref: string, opts: { fetchImpl?: typeof fetch } = {}): Promise<boolean | null> {
  const peer = growthPeer();
  if (!peer) return null;
  const res = await askPeer(stepActive, { ref }, { from: "communications", to: "growth", peer, timeoutMs: 10_000, fetchImpl: opts.fetchImpl });
  return res.ok ? res.data.active : null;
}

/** What a person wrote that asks to stop hearing from the company, as its whole message. */
const STOP_WORDS = /^\s*(stop|unsubscribe|opt[ -]?out|stop all|remove me)\s*[.!]?\s*$/i;
export const asksToStop = (text: string | null | undefined): boolean => !!text && STOP_WORDS.test(text);

/** The Growth template sent to this recipient most recently (within 30 days), if any: their writing is about it. */
export async function growthDeliveryTo(tx: Database, recipient: string): Promise<{ ref: string; fennecContactId: string | null } | null> {
  const [row] = (await tx.execute(sql`
    select growth_ref, fennec_contact_id from whatsapp_deliveries
    where kind = 'template' and recipient = ${recipient} and growth_ref is not null and created_at > now() - interval '30 days'
    order by created_at desc limit 1`)) as unknown as Array<{ growth_ref: string; fennec_contact_id: string | null }>;
  return row ? { ref: row.growth_ref, fennecContactId: row.fennec_contact_id } : null;
}
