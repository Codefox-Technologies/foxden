import { z } from "zod/v3";
import { leadWrite } from "@/lib/lead/http";
import { leadAction } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const body = z.object({ priority: z.union([z.literal(0), z.literal(50), z.literal(100)]) }).strict();

/** Plan 04 Phase 1, Priority: Normal 0, High 50 or Urgent 100. Offers come in priority first, then the age kept. */
export async function POST(req: Request, ctx: { params: Promise<{ visitId: string }> }) {
  const { visitId } = await ctx.params;
  return leadWrite(req, visitId, body, (lead, input, meta) => leadAction({ action: "priority", visitId, priority: input.priority, byUserId: lead.id, ...meta }));
}
