import { answerActivity } from "@codefox/shared/contracts/activity.ts";
import { activitySince } from "@/lib/activity";
import { adminFeed } from "@/lib/admin-feed";

/**
 * Arctic's activity log (`activity_log`, lib/activity.ts), read by Codefox Admin a page at a time for its one
 * Activity log (`@codefox/shared/contracts/activity.ts`). Not on any Arctic request's path. A row is ids and an
 * action key already; no name, address or meeting content is joined in.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return answerActivity(request, {
    app: "recall",
    secret: adminFeed()?.secret ?? null,
    read: activitySince,
  });
}
