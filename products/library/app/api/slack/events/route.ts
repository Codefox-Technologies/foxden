import { slackUnfurls } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { receiveSlackEvent } from "@/lib/integrations/slack/events";
import { enqueueDelivery } from "@/lib/outbox/jobs";

/**
 * POST /api/slack/events: Slack's Events API request URL, for link cards. No session: Slack is the caller, and its
 * signature over the raw body, checked before anything is read, is what authenticates it
 * (lib/integrations/slack/events.ts). It answers within Slack's three seconds; the cards are the delivery lane's.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A `link_shared` event is a few kilobytes; anything near this is not one. */
const MAX_BODY = 64 * 1024;

/** Slack's unfurl answer is a job of its own: a card is news only for a few minutes, so it is not tried for long. */
const ATTEMPTS = 3;

export async function POST(request: Request): Promise<Response> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return Response.json({ error: "too_large" }, { status: 413 });
  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY) return Response.json({ error: "too_large" }, { status: 413 });
  const answer = await receiveSlackEvent(
    { rawBody, timestamp: request.headers.get("x-slack-request-timestamp"), signature: request.headers.get("x-slack-signature") },
    {
      config: slackUnfurls(),
      enqueue: (job, idempotencyKey) => enqueueDelivery(getDb(), "library.deliver.slack.unfurl", { ...job }, { idempotencyKey, maxAttempts: ATTEMPTS }),
    },
  );
  return Response.json(answer.body, { status: answer.status });
}
