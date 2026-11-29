import { getDatabase } from "@/lib/db/client";
import { acceptSlackRequest, readSlackBody, slackResponse, type SlackAnswer } from "@/lib/slack/inbound";

export const dynamic = "force-dynamic";

// Slack's Events API Request URL (spec §5.4). No staff session and no same-origin check: Slack is the caller, and the
// signature over the raw body is what authenticates it. Nothing here does domain work; it accepts and answers within
// Slack's three seconds.
export async function POST(request: Request): Promise<Response> {
  return slackResponse(await accept(request));
}

async function accept(request: Request): Promise<SlackAnswer> {
  const rawBody = await readSlackBody(request);
  if (!rawBody) return { status: 413, noRetry: true };
  return acceptSlackRequest(getDatabase(), {
    route: "events",
    rawBody,
    timestamp: request.headers.get("x-slack-request-timestamp"),
    signature: request.headers.get("x-slack-signature"),
  });
}
