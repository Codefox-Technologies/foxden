import { getDb } from "@/lib/db/client";
import { receiveCorsacWebhook, SIGNATURE_HEADER } from "@/lib/integrations/corsac/webhook";

/**
 * POST /api/webhooks/corsac: Corsac's webhooks for the documents a room's gate made. No
 * session: the delivery is signed with the secret Corsac minted for this endpoint (`CORSAC_WEBHOOK_SECRET`),
 * and `receiveCorsacWebhook` checks it before it reads anything (lib/integrations/corsac/webhook.ts).
 */
export const runtime = "nodejs";

/** Corsac's events are a few hundred bytes; anything near this is not one. */
const MAX_BODY = 64 * 1024;

export async function POST(request: Request): Promise<Response> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return Response.json({ error: "too_large" }, { status: 413 });
  const body = await request.text();
  if (body.length > MAX_BODY) return Response.json({ error: "too_large" }, { status: 413 });
  const answer = await receiveCorsacWebhook(getDb(), { signature: request.headers.get(SIGNATURE_HEADER), deliveryId: request.headers.get("x-corsac-delivery"), body });
  return Response.json({ message: answer.message }, { status: answer.status });
}
