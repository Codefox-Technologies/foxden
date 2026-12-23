import { SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { subscriberDeliverySecret } from "@codefox/shared/contracts/suite-event-subscribers.ts";
import { EVENT_ID_HEADER, SUITE_EVENT_TYPES, validateSuiteEvent, verifyEventDelivery } from "@codefox/shared/contracts/suite-events.ts";
import { adminConnected, env } from "@/lib/config/env";
import { handlersOn } from "@/lib/suite-events/handlers";

/**
 * The body is capped, and the signature is checked over the raw body (inside five minutes) before anything is
 * done. A type no handler takes is answered and ignored. Off (503, nothing read) until Growth is connected to
 * Admin and a handler is on.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BODY_BYTES = 64 * 1024;
const refuse = (error: string, status: number) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

/** Null once it passes the cap, whatever length the request claimed. */
async function readCapped(request: Request): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export async function POST(request: Request): Promise<Response> {
  const e = env();
  const handlers = handlersOn(e);
  if (!adminConnected(e) || handlers.length === 0) return refuse("not_configured", 503);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return refuse("too_large", 413);
  const raw = await readCapped(request);
  if (raw === null) return refuse("too_large", 413);
  const checked = verifyEventDelivery({
    rawBody: raw,
    secret: subscriberDeliverySecret(e.CODEFOX_AUTH_FEED_SECRET!),
    headers: { timestamp: request.headers.get(TIMESTAMP_HEADER), signature: request.headers.get(SIGNATURE_HEADER) },
  });
  // Nothing is done for a delivery whose signature does not hold: a rotated feed secret mends itself at the hourly
  // ask of Admin (`runStudioTick`), never on a stranger's request.
  if (!checked.ok) return refuse(checked.reason, 401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return refuse("invalid_body", 400);
  }
  const event = validateSuiteEvent(body);
  // A type this build does not know yet is answered and ignored, so Admin neither retries it nor counts the door
  // as failing.
  if (!event.ok && !(SUITE_EVENT_TYPES as readonly string[]).includes(String((body as { type?: unknown } | null)?.type))) return Response.json({ ignored: true }, { headers: { "cache-control": "no-store" } });
  if (!event.ok) return refuse("invalid_body", 400);
  if (request.headers.get(EVENT_ID_HEADER) !== event.event.id) return refuse("invalid_body", 400);
  // Every handler of the type hears it, in turn: queued when any did something.
  let queued = false;
  for (const handler of handlers.filter((h) => h.type === event.event.type)) if ("queued" in (await handler.handle(event.event))) queued = true;
  return Response.json(queued ? { queued: true } : { ignored: true }, { headers: { "cache-control": "no-store" } });
}
