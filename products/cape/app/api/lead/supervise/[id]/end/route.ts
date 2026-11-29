import { z } from "zod/v3";
import { leadWrite } from "@/lib/lead/http";
import { superviseEnd } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

/** Stage 5e: Stop listening. Idempotent; another lead's supervision is `not_found`. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return leadWrite(req, id, z.object({}).strict(), (lead, _input, meta) => superviseEnd({ leadUserId: lead.id, supervisionId: id, ...meta }));
}
