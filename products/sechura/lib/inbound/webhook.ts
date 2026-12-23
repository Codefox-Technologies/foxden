import { sql } from "drizzle-orm";
import { inboundWebhookV1Schema, STANDARD_WEBHOOK_HEADERS, verifyStandardWebhook } from "@codefox/shared/contracts/intake.ts";
import { getDb } from "@/lib/db/client";
import { one } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { openSecret, type EndpointRow } from "./endpoints";
import { accepted, failed, invalid, overLimit, readRaw, unauthorized } from "./http";
import { receiveInbound } from "./receive";

/**
 * Standard Webhooks signing: `webhook-id`, `webhook-timestamp` (±5 min) and the exact body bytes are under
 * the MAC. The signed `webhook-id` is the dedup key, kept 30 days, so a replayed delivery starts nothing.
 * A top-level `correlation` of `webhook:<effect id>` resumes a run waiting for this callback.
 */
export const WEBHOOK_MAX_BYTES = 256 * 1024;
const CORRELATION = /^webhook:[A-Za-z0-9:_-]{1,250}$/;

export async function handleInboundWebhook(req: Request, endpointId: string): Promise<Response> {
  if (!isUuid(endpointId)) return unauthorized();
  const raw = await readRaw(req, WEBHOOK_MAX_BYTES);
  if (!raw.ok) return raw.res;
  const ep = await one<EndpointRow>(getDb() as never, sql`
    SELECT * FROM inbound_endpoint WHERE id = ${endpointId} AND kind = 'webhook' AND disabled_at IS NULL`);
  if (!ep?.secret_box) return unauthorized();
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(raw.bytes);
  } catch {
    return unauthorized(); // Not even the bytes a signer could have meant
  }
  if (!verifyStandardWebhook((n) => req.headers.get(n), text, openSecret(ep.secret_box))) return unauthorized();
  const limited = overLimit(ep.id);
  if (limited) return limited;

  // Authenticated from here: validation errors may say what is wrong.
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return invalid("The body must be JSON.");
  }
  const payload = inboundWebhookV1Schema.safeParse({
    v: 1, endpoint: ep.key, id: req.headers.get(STANDARD_WEBHOOK_HEADERS.id), body, receivedAt: new Date().toISOString(),
  });
  if (!payload.success) return invalid("The body must be a JSON object.");
  const c = (payload.data.body as { correlation?: unknown }).correlation;
  const correlation = typeof c === "string" && CORRELATION.test(c) ? [c] : [];

  try {
    const r = await receiveInbound({
      workspaceId: ep.workspace_id, endpointId: ep.id, source: "webhook", channel: ep.key,
      externalId: `${ep.id}:${payload.data.id}`, correlation, payload: payload.data, contractVersion: 1,
    });
    return accepted(r.status === "duplicate");
  } catch (e) {
    return failed(e);
  }
}
