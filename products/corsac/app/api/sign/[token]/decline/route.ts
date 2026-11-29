import { z } from "zod/v3";
import { declineCeremony } from "@/lib/ceremony/actions";
import { extractMeta, parseBody, toResponse } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";

const bodySchema = z.object({ reason: z.string() });

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await ctx.params;
    const { reason } = await parseBody(req, bodySchema);
    await declineCeremony(db, token, { reason }, extractMeta(req));
    return Response.json({ ok: true });
  } catch (e) {
    return toResponse(e);
  }
}
