import { z } from "zod/v3";
import { leadWrite } from "@/lib/lead/http";
import { leadAction } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

/** Plan 04 Phase 1 (MS-5 4): a lead resets an agent set Away (missed calls), and their miss count, from the agent's card. */
export async function POST(req: Request, ctx: { params: Promise<{ userId: string }> }) {
  const { userId } = await ctx.params;
  if (!/^usr_[A-Za-z0-9]{16}$/.test(userId)) return Response.json({ code: "not_found" }, { status: 404 });
  return leadWrite(req, userId, z.object({}).strict(), (lead, _input, meta) => leadAction({ action: "reset-away", userId, byUserId: lead.id, ...meta }));
}
