import { z } from "zod/v3";
import { delegateCeremony } from "@/lib/ceremony/actions";
import { extractMeta, parseBody, toResponse } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { RateLimitedError } from "@/lib/rate-limit";

const bodySchema = z.object({ name: z.string(), email: z.string(), reason: z.string() });

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await ctx.params;
    const body = await parseBody(req, bodySchema);
    await delegateCeremony(db, token, body, extractMeta(req));
    return Response.json({ ok: true });
  } catch (e) {
    if (e instanceof RateLimitedError) return Response.json({ error: e.message }, { status: 429 });
    return toResponse(e);
  }
}
