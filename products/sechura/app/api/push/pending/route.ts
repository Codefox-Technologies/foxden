import { currentActor, isSameOrigin } from "@/lib/auth/cookies";
import { withCommandTx } from "@/lib/db/tx";
import { ENDPOINT_MAX, pushConfigured } from "@/lib/push/config";
import { pendingPushes } from "@/lib/push/pending";

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return new Response(null, { status: 403 });
  const actor = await currentActor();
  if (!actor || actor.channel !== "ui") return new Response(null, { status: 401 });
  const input = await request.json().catch(() => null);
  const endpoint = input?.endpoint;
  if (typeof endpoint !== "string" || endpoint.length > ENDPOINT_MAX) return new Response(null, { status: 400 });
  const shown = pushConfigured() ? await withCommandTx((tx) => pendingPushes(tx, actor, endpoint)) : [];
  return Response.json(shown, { headers: { "Cache-Control": "no-store" } });
}
