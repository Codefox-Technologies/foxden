import { rateLimit } from "@codefox/shared/http/rate-limit";
import { openChannel } from "@/lib/calendar-push";
import { userOfPushChannel } from "@/lib/db";
import { kickCalendar } from "@/lib/sync";

export const dynamic = "force-dynamic";

/**
 * The channel token says the notice is ours and the channel says whose calendar; what changed is asked of
 * Google.
 */
export async function POST(req: Request): Promise<Response> {
  const channelId = openChannel(req.headers.get("x-goog-channel-token"));
  if (!channelId || channelId !== req.headers.get("x-goog-channel-id")) return new Response(null, { status: 404 });
  // `sync` only says the channel is open.
  if (req.headers.get("x-goog-resource-state") === "sync") return new Response(null, { status: 200 });
  if (rateLimit("calendar-push", channelId, { max: 30, windowMs: 60_000 })) {
    const userId = await userOfPushChannel(channelId);
    if (userId) kickCalendar(userId);
  }
  // A channel we no longer keep ends by itself; refusing it would only have Google try again.
  return new Response(null, { status: 200 });
}
