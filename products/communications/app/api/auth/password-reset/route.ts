import { rateLimit } from "@codefox/shared/http/rate-limit";
import { requireSameOrigin } from "@/lib/auth/request";
import { createPasswordReset, renderPasswordResetEmail } from "@/lib/auth/reset";
import { config } from "@/lib/config";
import { getDatabase } from "@/lib/db/client";
import { emailAvailable, sendEmail } from "@/lib/email/transport";
import { AppError } from "@/lib/errors";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { passwordResetRequestSchema } from "@/lib/http/schemas";
import { organisationName } from "@/lib/org";

export const dynamic = "force-dynamic";

/**
 * Ask for a reset link (`lib/auth/reset.ts`). The answer is the same whatever the address, so it tells nobody which
 * addresses have an account, and the mail is sent without being waited for, so its time tells nobody either.
 */
export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    if (!emailAvailable()) throw new AppError("auth.reset_unavailable", 409, "This server cannot send email yet, so no reset link can reach you. Ask whoever runs it to switch email on.");
    const { email } = passwordResetRequestSchema.parse(await readJson(request));
    if (!rateLimit("password-reset", email.toLowerCase(), { max: 3, windowMs: 15 * 60_000 })) {
      throw new AppError("rate_limited", 429, "Too many requests. Try again later.");
    }
    const token = await createPasswordReset(getDatabase(), email);
    if (token) {
      const orgName = organisationName();
      const url = new URL(`/reset-password?token=${encodeURIComponent(token)}`, config().BASE_URL).href;
      void sendEmail(renderPasswordResetEmail({ to: email, url, orgName }), orgName)
        .catch((error) => console.warn("[reset] email not sent:", error instanceof Error ? error.message : String(error)));
    }
    return dataResponse({ sent: true });
  });
}
