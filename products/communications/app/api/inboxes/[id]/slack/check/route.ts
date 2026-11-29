import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { emptyInputSchema } from "@/lib/http/schemas";
import { slackPathSchema } from "@/lib/http/slack";
import { directBackend } from "@/lib/slack/direct";
import { checkSlackChannel, getSlackInboxSettings, queueSlackTest } from "@/lib/slack/settings";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

// Send test for a webhook inbox: queues one sample notice. The worker posts it and records Slack's answer, which
// the inbox's settings carry as `lastTest`; the page polls for it. Check for a thread inbox: joins the channel and
// posts one line there now, answering with the channel's state or a sentence saying what to fix.
export async function POST(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = slackPathSchema.parse(await context.params);
    emptyInputSchema.parse(await readJson(request));
    if ((await getSlackInboxSettings(db, actor, id)).delivery === "app") return dataResponse(await checkSlackChannel(db, directBackend(), actor, id));
    return dataResponse(await queueSlackTest(db, actor, id), { status: 202 });
  });
}
