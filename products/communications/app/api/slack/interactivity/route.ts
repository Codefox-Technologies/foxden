import { getDatabase } from "@/lib/db/client";
import { acceptSlackRequest, readSlackBody, slackResponse } from "@/lib/slack/inbound";

export const dynamic = "force-dynamic";

// Slack's Interactivity Request URL (spec §5.4). Signed like the events route; until the cards carry buttons
// (slice 4), a verified payload is acknowledged and ignored.
export async function POST(request: Request): Promise<Response> {
  const rawBody = await readSlackBody(request);
  if (!rawBody) return slackResponse({ status: 413, noRetry: true });
  return slackResponse(await acceptSlackRequest(getDatabase(), {
    route: "interactivity",
    rawBody,
    timestamp: request.headers.get("x-slack-request-timestamp"),
    signature: request.headers.get("x-slack-signature"),
  }));
}
