import { requestOtp } from "@/lib/ceremony/actions";
import { toResponse } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";

export async function POST(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await ctx.params;
    await requestOtp(db, token);
    return Response.json({ ok: true });
  } catch (e) {
    return toResponse(e);
  }
}
