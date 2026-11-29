import { z } from "zod/v3";
import { leadWrite } from "@/lib/lead/http";
import { superviseMode } from "@/lib/voice/inbound";

export const dynamic = "force-dynamic";

const body = z.object({ mode: z.enum(["listen", "whisper", "barge"]) }).strict();

/** Stage 5e: switch an open supervision between Listen, Whisper and Barge — no re-dial (`03` §2.6). */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return leadWrite(req, id, body, (lead, input, meta) => superviseMode({ leadUserId: lead.id, supervisionId: id, mode: input.mode, ...meta }));
}
