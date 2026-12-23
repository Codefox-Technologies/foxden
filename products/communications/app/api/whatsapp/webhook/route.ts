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

// No staff session and no same-origin check: Meta is the caller, and the signature over the raw body is what
// authenticates it. This accepts and answers quickly; the worker processes what was kept.
// 404 when the connector is off or nothing is connected, so an unused endpoint does not look like it works.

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
