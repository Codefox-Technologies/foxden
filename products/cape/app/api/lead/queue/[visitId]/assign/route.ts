import { z } from "zod/v3";
import { leadWrite } from "@/lib/lead/http";
import { leadAction } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const body = z.object({ userId: z.string().regex(/^usr_[A-Za-z0-9]{16}$/) }).strict();

/** Plan 04 Phase 1, Assign…: offer this waiting caller to one Available agent; it lapses unanswered and goes back to everyone. */
export async function POST(req: Request, ctx: { params: Promise<{ visitId: string }> }) {
  const { visitId } = await ctx.params;
  return leadWrite(req, visitId, body, (lead, input, meta) => leadAction({ action: "assign", visitId, userId: input.userId, byUserId: lead.id, ...meta }));
}
