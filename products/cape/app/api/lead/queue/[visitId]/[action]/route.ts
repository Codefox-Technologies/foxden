import { z } from "zod/v3";
import { leadWrite } from "@/lib/lead/http";
import { leadAction } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const ACTIONS = {
  assign: z.object({ userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/) }).strict(),
  priority: z.object({ priority: z.union([z.literal(0), z.literal(50), z.literal(100)]) }).strict(),
  pull: z.object({}).strict(),
};

export async function POST(req: Request, ctx: { params: Promise<{ visitId: string; action: string }> }) {
  const { visitId, action } = await ctx.params;
  if (action === "assign") return leadWrite(req, visitId, ACTIONS.assign, (lead, input, meta) => leadAction({ action, visitId, userId: input.userId, byUserId: lead.id, ...meta }));
  if (action === "priority") return leadWrite(req, visitId, ACTIONS.priority, (lead, input, meta) => leadAction({ action, visitId, priority: input.priority, byUserId: lead.id, ...meta }));
  if (action === "pull") return leadWrite(req, visitId, ACTIONS.pull, (lead, _input, meta) => leadAction({ action, visitId, byUserId: lead.id, ...meta }));
  return Response.json({ code: "not_found" }, { status: 404 });
}
