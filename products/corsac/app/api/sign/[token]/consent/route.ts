import { acceptConsent } from "@/lib/ceremony/actions";
import { extractMeta, toResponse } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await ctx.params;
    await acceptConsent(db, token, extractMeta(req));
    return Response.json({ ok: true });
  } catch (e) {
    return toResponse(e);
  }
}
