import { ATTACHMENT_MESSAGE_MAX_BYTES } from "@/lib/attachments/limits";
import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { sendStaffMessage } from "@/lib/domain/staff";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { consumeLimit } from "@/lib/http/limits";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { conversationGetInputSchema, staffMessageInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = conversationGetInputSchema.pick({ id: true }).parse(await context.params);
    // Throttled before the body is read: the attachment budget is a multi-megabyte buffer.
    await consumeLimit(db, `staff-message:${actor.id}`, 30, 60);
    const input = staffMessageInputSchema.parse(await readJson(request, ATTACHMENT_MESSAGE_MAX_BYTES));
    return dataResponse(await sendStaffMessage(db, actor, id, input), { status: 201 });
  });
}
