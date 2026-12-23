import { boundedJson } from "@codefox/shared/http/body";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { openChannel } from "@/lib/calendar-push";
import { saveCalendarWatch, userOfPushChannel } from "@/lib/db";
import { kickCalendar } from "@/lib/sync";

export const dynamic = "force-dynamic";

const MAX_BYTES = 256 * 1024;

/** `clientState` says it is ours; nothing else in the body is believed, and what changed is asked of Graph. */
export async function POST(req: Request): Promise<Response> {
  // Graph proves the address before it makes a subscription: its token comes back as plain text.
  const validation = new URL(req.url).searchParams.get("validationToken");
  if (validation !== null) {
    if (validation.length > 2_000) return new Response(null, { status: 400 });
    return new Response(validation, { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });
  }
  const body = await boundedJson<{ value?: unknown }>(req, MAX_BYTES, { maxArrayLength: 1_000 }).catch(() => null);
  const notices = Array.isArray(body?.value) ? (body.value as Array<{ clientState?: unknown; lifecycleEvent?: unknown } | null>) : [];
  const ours = new Map<string, unknown[]>();
  for (const notice of notices) {
    const channelId = openChannel(typeof notice?.clientState === "string" ? notice.clientState : null);
    if (channelId) ours.set(channelId, [...(ours.get(channelId) ?? []), notice?.lifecycleEvent]);
  }
  if (ours.size === 0) return new Response(null, { status: 404 });
  for (const [channelId, events] of ours) {
    if (!rateLimit("calendar-push", channelId, { max: 30, windowMs: 60_000 })) continue;
    const userId = await userOfPushChannel(channelId);
    if (!userId) continue;
    // Renewing is what re-authorizes it; the next minute's run makes it again.
    if (events.includes("reauthorizationRequired")) await saveCalendarWatch(userId, { channelUntil: null });
    if (events.includes("subscriptionRemoved")) await saveCalendarWatch(userId, { channelUntil: null, channelRef: null });
    kickCalendar(userId);
  }
  return new Response(null, { status: 202 });
}
