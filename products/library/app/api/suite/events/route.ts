import { SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { subscriberDeliverySecret } from "@codefox/shared/contracts/suite-event-subscribers.ts";
import { EVENT_ID_HEADER, validateSuiteEvent, verifyEventDelivery } from "@codefox/shared/contracts/suite-events.ts";
import { adminPeer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { receiveSuiteEvent } from "@/lib/brain/moments/receive";
import { reaskAfterRefusal } from "@/lib/brain/moments/subscribe";

/**
 * POST /api/suite/events: the suite's events, as Foxden Admin's router delivers them to the subscription Library asked
 * for (H11). Off until Library is connected to Admin (its origin and Library's feed secret): without
 * them, 503 and nothing is read. The signature is the one every subscriber checks (`verifyEventDelivery`, over the raw
 * body, inside five minutes), with the key both sides derive from the feed secret; the event is then read with the
 * shared contract, which refuses any field it does not name. lib/brain/moments/receive.ts keeps it, once, for the
 * moment that hears it. A refusal is a code: Admin's router retries a 5xx and gives up on any other 4xx.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** An event is ids and a few facts: a body far past this is not one. */
const MAX_BODY_CHARS = 64 * 1024;

const refuse = (error: string, status: number) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request): Promise<Response> {
  const peer = adminPeer();
  if (!peer) return refuse("not_configured", 503);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_CHARS) return refuse("invalid_body", 400);
  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) return refuse("invalid_body", 400);
  const checked = verifyEventDelivery({
    rawBody: raw,
    secret: subscriberDeliverySecret(peer.secret),
    headers: { timestamp: request.headers.get(TIMESTAMP_HEADER), signature: request.headers.get(SIGNATURE_HEADER) },
  });
  if (!checked.ok) {
    // A signature that does not hold is how a rotated feed secret shows: Admin is asked again, at most every five minutes.
    if (checked.reason === "bad_signature") await reaskAfterRefusal(getDb()).catch(() => undefined);
    return refuse(checked.reason, 401);
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return refuse("invalid_body", 400);
  }
  const event = validateSuiteEvent(body);
  if (!event.ok) return refuse("invalid_body", 400);
  // The id header is outside the signature: it must say what the signed body says, or it is not this delivery.
  if (request.headers.get(EVENT_ID_HEADER) !== event.event.id) return refuse("invalid_body", 400);
  const received = await receiveSuiteEvent(getDb(), event.event);
  return Response.json(received, { headers: { "cache-control": "no-store" } });
}
