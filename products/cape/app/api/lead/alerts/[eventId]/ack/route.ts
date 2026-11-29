import { z } from "zod/v3";
import { leadWrite } from "@/lib/lead/http";
import { leadAction } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

/** Plan 04 Phase 1: acknowledge an alert — `alert.acknowledged` and an access-log row, in one engine decision. */
export async function POST(req: Request, ctx: { params: Promise<{ eventId: string }> }) {
  const { eventId } = await ctx.params;
  if (!/^evt_[A-Za-z0-9]{16}$/.test(eventId)) return Response.json({ code: "not_found" }, { status: 404 });
  return leadWrite(req, eventId, z.object({}).strict(), (lead, _input, meta) => leadAction({ action: "ack", eventId, byUserId: lead.id, ...meta }));
}
