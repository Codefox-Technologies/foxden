import { acknowledgeCeremony } from "@/lib/ceremony/actions";
import { extractMeta, toResponse } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await ctx.params;
    return Response.json(await acknowledgeCeremony(db, token, extractMeta(req)));
  } catch (e) {
    return toResponse(e);
  }
}
