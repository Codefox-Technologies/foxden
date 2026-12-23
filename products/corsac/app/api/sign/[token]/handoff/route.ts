import { z } from "zod/v3";
import { mintHandoff } from "@/lib/ceremony/handoff";
import { extractMeta, parseBody, toResponse } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";

const bodySchema = z.object({ fieldId: z.string() });

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await ctx.params;
    const body = await parseBody(req, bodySchema);
    return Response.json(await mintHandoff(db, token, body.fieldId, extractMeta(req)));
  } catch (e) {
    return toResponse(e);
  }
}
