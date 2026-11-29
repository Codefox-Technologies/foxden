import { connectorEnabled } from "@/lib/connectors";
import { getDatabase } from "@/lib/db/client";
import {
  acceptWhatsAppWebhook,
  readWhatsAppBody,
  verifyWhatsAppSubscription,
  whatsAppResponse,
} from "@/lib/whatsapp/inbound";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Meta's webhook address for this instance. No staff session and no same-origin check: Meta is the caller, and the
// signature over the raw body is what authenticates it. Nothing here does domain work — it accepts and answers
// quickly, and the worker processes what was kept.
//
// 404 when the connector is turned off in the environment or nothing is connected, so an instance that does not use
// WhatsApp does not advertise an endpoint that looks like it works.

/** Meta's subscription handshake: it echoes the challenge once the verify token matches. */
export async function GET(request: Request): Promise<Response> {
  if (!connectorEnabled("whatsapp")) return whatsAppResponse({ status: 404 });
  const params = new URL(request.url).searchParams;
  return whatsAppResponse(await verifyWhatsAppSubscription(getDatabase(), params));
}

export async function POST(request: Request): Promise<Response> {
  if (!connectorEnabled("whatsapp")) return whatsAppResponse({ status: 404 });
  const rawBody = await readWhatsAppBody(request);
  return whatsAppResponse(await acceptWhatsAppWebhook(getDatabase(), {
    rawBody,
    signature: request.headers.get("x-hub-signature-256"),
  }));
}
