import { z } from "zod/v3";
import { leadWrite } from "@/lib/lead/http";
import { leadAction } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

/** Plan 04 Phase 1, Take call: this waiting caller to the lead's own console (Available), which takes it at once. */
export async function POST(req: Request, ctx: { params: Promise<{ visitId: string }> }) {
  const { visitId } = await ctx.params;
  return leadWrite(req, visitId, z.object({}).strict(), (lead, _input, meta) => leadAction({ action: "pull", visitId, byUserId: lead.id, ...meta }));
}
