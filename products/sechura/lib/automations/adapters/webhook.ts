import { pinnedPost } from "@codefox/shared/net/outbound.ts";
import { outboundWebhookV1Schema, signStandardWebhook } from "@codefox/shared/contracts/intake.ts";
import { sql } from "drizzle-orm";
import { one, withCommandTx } from "@/lib/db/tx";
import { signingSecretFor } from "@/lib/inbound/endpoints";
import { vetEgress } from "@/lib/inbound/egress";
import type { ActionT, EffectAdapter, EffectContext, EffectOutcome } from "../contract";
import { adapterFor, registerEffectAdapter } from "../engine/adapters";
import { MAX_RESPONSE_BYTES, responseBinding } from "../engine/payload";
import { readRemoteContext } from "../engine/run";
import { assertAiTextMayLeave } from "@/lib/ai/step/leave";

/**
 * `call_webhook`, AT LEAST ONCE: a retry re-sends the SAME effect id (the body's `id`, the signed
 * `webhook-id`, the `Idempotency-Key`), and receivers dedupe on it.
 * Egress: the URL is vetted by the SSRF guard and the request dials exactly the vetted address (no second
 * DNS lookup, so no rebinding); redirects are never followed; at most 64 KB of the response is read, and
 * none is stored unless the step keeps it (`as`).
 * Body values are evaluated as the automation's service principal, so only fields it can read leave.
 * 408, 425, 429, 5xx, a timeout or a network error is retried; any other non-2xx status fails for good.
 */
type CallWebhook = Extract<ActionT, { kind: "call_webhook" }>;

export const WEBHOOK_TIMEOUT_MS = 10_000;
const RETRY_STATUS = new Set([408, 425, 429]);

const flat = (v: unknown): string | number | boolean | null =>
  v === null || v === undefined ? null
  : typeof v === "string" ? v.slice(0, 10_000)
  : typeof v === "number" || typeof v === "boolean" ? v
  : Array.isArray(v) ? v.map((x) => (typeof x === "string" || typeof x === "number" ? String(x) : "")).filter(Boolean).join(", ").slice(0, 10_000)
  : JSON.stringify(v).slice(0, 10_000);

async function execute(ctx: EffectContext, a: CallWebhook): Promise<EffectOutcome> {
  // ONE snapshot with the AI-text check in it, so a retry re-checks and nothing AI-written leaves without
  // the opt-in and an evaluated model.
  const data = await readRemoteContext(ctx, async (c) => {
    await assertAiTextMayLeave(c.tx, c, a);
    const d: Record<string, string | number | boolean | null> = {};
    for (const [k, v] of Object.entries(a.body ?? {})) d[k] = flat(await c.expr(v));
    return d;
  });
  // A remote adapter holds no engine transaction: its own short ones.
  const auto = await withCommandTx((tx) => one<{ key: string }>(tx, sql`
    SELECT a.key FROM automation a JOIN automation_run r ON r.automation_id = a.id WHERE r.id = ${ctx.runId}`));
  const correlation = `webhook:${ctx.effectId}`;
  const body = outboundWebhookV1Schema.parse({
    v: 1, type: "automation.webhook", id: ctx.effectId, timestamp: new Date().toISOString(),
    automation: auto!.key, run: ctx.runId, correlation, data,
  });

  const target = await vetEgress(a.url); // DomainError(validation) → the step fails, never retried
  const raw = JSON.stringify(body);
  const headers = {
    "content-type": "application/json",
    "user-agent": "Sechura-Webhooks/1",
    ...signStandardWebhook(ctx.effectId, raw, await withCommandTx((tx) => signingSecretFor(tx, ctx.workspaceId, target.url.toString()))),
  };
  let status: number;
  let answer = "";
  try {
    const res = await pinnedPost({
      url: target.url, address: target.addresses[0]!.address, headers, body: raw,
      timeoutMs: WEBHOOK_TIMEOUT_MS, timeoutLabel: "webhook",
      // One byte past the cap tells "too large" from "exactly the cap".
      maxBytes: MAX_RESPONSE_BYTES + 1,
    });
    status = res.status;
    answer = res.body;
  } catch (e) {
    return { state: "failed", error: `The receiver didn't answer (${e instanceof Error ? e.message : "network error"}).`, retryable: true };
  }
  if (status >= 200 && status < 300) {
    if (!a.as) return { state: "sent", remoteRef: String(status), output: { correlation, status } };
    const bound = responseBinding(answer, Buffer.byteLength(answer) > MAX_RESPONSE_BYTES, a.response?.fields);
    return { state: "sent", remoteRef: String(status), output: bound.ok
      ? { correlation, status, as: a.as, response: bound.values }
      : { correlation, status, as: a.as, response: null, responseError: bound.reason } };
  }
  if (status >= 500 || RETRY_STATUS.has(status)) return { state: "failed", error: `The receiver answered ${status}.`, retryable: true };
  return { state: "failed", error: `The receiver answered ${status}${status >= 300 && status < 400 ? " (redirects aren't followed)" : ""}.`, retryable: false };
}

export const webhookAdapter: EffectAdapter<"call_webhook"> = {
  kinds: ["call_webhook"],
  guarantee: "at_least_once",
  execute: (ctx, a) => execute(ctx, a),
};

/** Never replaces an adapter someone else registered (test fakes). */
export function registerWebhookAdapter(): void {
  if (!adapterFor("call_webhook")) registerEffectAdapter(webhookAdapter as EffectAdapter);
}
