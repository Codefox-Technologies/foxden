import { getDb } from "@/lib/db/client";
import { receiveDelivery } from "@/lib/mirror/webhook";

/**
 * POST /api/mirrors/<spaceId>/github: a mirrored space's GitHub webhook (§5.7). No session: the
 * delivery is signed with the mirror's own webhook secret, and `receiveDelivery` checks that, a
 * replay and the branch before it asks for a run (lib/mirror/webhook.ts).
 */
export const runtime = "nodejs";

/** GitHub's own ceiling on a delivery. */
const MAX_BODY = 25 * 1024 * 1024;

export async function POST(request: Request, { params }: { params: Promise<{ spaceId: string }> }): Promise<Response> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return Response.json({ error: "too_large" }, { status: 413 });
  const body = await request.text();
  if (body.length > MAX_BODY) return Response.json({ error: "too_large" }, { status: 413 });
  const answer = await receiveDelivery(getDb(), {
    spaceId: (await params).spaceId,
    event: request.headers.get("x-github-event"),
    deliveryId: request.headers.get("x-github-delivery"),
    signature: request.headers.get("x-hub-signature-256"),
    body,
  });
  return Response.json({ message: answer.message }, { status: answer.status });
}
