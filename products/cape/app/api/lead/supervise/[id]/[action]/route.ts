import { z } from "zod/v3";
import { leadWrite } from "@/lib/lead/http";
import { superviseEnd, superviseMode } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const newMode = z.object({ mode: z.enum(["listen", "whisper", "barge"]) }).strict();

/** Idempotent. Another lead's supervision is `not_found`. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string; action: string }> }) {
  const { id, action } = await ctx.params;
  if (action === "mode") return leadWrite(req, id, newMode, (lead, input, meta) => superviseMode({ leadUserId: lead.id, supervisionId: id, mode: input.mode, ...meta }));
  if (action === "end") return leadWrite(req, id, z.object({}).strict(), (lead, _input, meta) => superviseEnd({ leadUserId: lead.id, supervisionId: id, ...meta }));
  return Response.json({ code: "not_found" }, { status: 404 });
}
