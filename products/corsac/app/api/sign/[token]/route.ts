import { signedInEmail } from "@/lib/ceremony/account";
import { loadCeremony } from "@/lib/ceremony/actions";
import { CEREMONY_COOKIE, readCookie, toResponse } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";

/** The first GET records link_opened (never arms anything). */
export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await ctx.params;
    return Response.json(
      await loadCeremony(db, token, readCookie(req, CEREMONY_COOKIE), await signedInEmail()),
    );
  } catch (e) {
    return toResponse(e);
  }
}
