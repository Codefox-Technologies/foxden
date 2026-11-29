import { recordViewed } from "@/lib/ceremony/actions";
import { extractMeta, toResponse } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";

/**
 * The render beacon. Fired via sendBeacon, whose body arrives as
 * text/plain — the body carries nothing, so it is never read.
 */
export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await ctx.params;
    await recordViewed(db, token, extractMeta(req));
    return Response.json({ ok: true });
  } catch (e) {
    return toResponse(e);
  }
}
