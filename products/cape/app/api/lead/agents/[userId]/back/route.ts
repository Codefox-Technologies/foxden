import { z } from "zod/v3";
import { leadWrite } from "@/lib/lead/http";
import { leadAction } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ userId: string }> }) {
  const { userId } = await ctx.params;
  if (!/^usr_[A-Za-z0-9]{16}$/.test(userId)) return Response.json({ code: "not_found" }, { status: 404 });
  return leadWrite(req, userId, z.object({}).strict(), (lead, _input, meta) => leadAction({ action: "reset-away", userId, byUserId: lead.id, ...meta }));
}
