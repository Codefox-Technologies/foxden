import { z } from "zod/v3";
import { submitAccessCode } from "@/lib/ceremony/actions";
import { CEREMONY_COOKIE, parseBody, readCookie, toResponse } from "@/lib/ceremony/http";
import { newToken } from "@codefox/shared/auth/tokens.ts";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";

// Length is checked in the service (parseAccessCode) so a wrong-length guess
// counts as a failed attempt like any other; the body only has to be a string.
const bodySchema = z.object({ code: z.string().max(256) });

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await ctx.params;
    const { code } = await parseBody(req, bodySchema);
    // Same session pattern as /otp/verify: the proof binds to this browser's
    // ceremony cookie, so a forwarded link cannot inherit it.
    const existing = readCookie(req, CEREMONY_COOKIE);
    const session = existing ?? `cer_${newToken()}`;
    const result = await submitAccessCode(db, token, code, session);
    const res = Response.json(result);
    if (result.verified && !existing) {
      const secure = env().BASE_URL.startsWith("https") ? " Secure;" : "";
      res.headers.set(
        "set-cookie",
        `${CEREMONY_COOKIE}=${session}; HttpOnly;${secure} SameSite=Lax; Path=/; Max-Age=3600`,
      );
    }
    return res;
  } catch (e) {
    return toResponse(e);
  }
}
