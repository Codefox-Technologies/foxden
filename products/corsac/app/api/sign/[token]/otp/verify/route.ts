import { z } from "zod/v3";
import { submitOtp } from "@/lib/ceremony/actions";
import { CEREMONY_COOKIE, ceremonyCookie, parseBody, readCookie, toResponse } from "@/lib/ceremony/http";
import { newToken } from "@codefox/shared/auth/tokens.ts";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { OTP_CODE_LENGTH } from "@/lib/otp";

const bodySchema = z.object({
  code: z.string().regex(new RegExp(`^\\d{${OTP_CODE_LENGTH}}$`), `The code is ${OTP_CODE_LENGTH} digits`),
  // Sent by the ceremony when it runs inside a host app's iframe: picks the
  // third-party cookie flavour (ceremonyCookie). Asking for it grants nothing.
  embedded: z.boolean().optional(),
});

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await ctx.params;
    const { code, embedded } = await parseBody(req, bodySchema);
    // Reuse this browser's ceremony cookie if present, otherwise mint one. The
    // verified OTP binds to it, so a forwarded link (a different browser with
    // no cookie) cannot inherit the proof.
    const existing = readCookie(req, CEREMONY_COOKIE);
    const session = existing ?? `cer_${newToken()}`;
    const result = await submitOtp(db, token, code, session);
    const res = Response.json(result);
    if (result.verified && !existing) {
      res.headers.set(
        "set-cookie",
        ceremonyCookie(session, {
          secure: env().BASE_URL.startsWith("https"),
          embedded: embedded === true,
        }),
      );
    }
    return res;
  } catch (e) {
    return toResponse(e);
  }
}
