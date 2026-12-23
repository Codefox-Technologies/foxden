import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { signInDoors } from "@/lib/auth/codefox";
import { clientIp, isSameOrigin } from "@/lib/auth/cookies";
import { requestMagicLink } from "@/lib/auth/magic-link";
import { allowedEmailDomains, env } from "@/lib/config/env";
import { sendMail } from "@/lib/email/transport";
import { logError } from "@/lib/ops/log";
import { PRODUCT_NAME } from "@/lib/product";

export const dynamic = "force-dynamic";

// Per IP; the per-address cap is in the database.
const IP_LIMIT = { max: 10, windowMs: 15 * 60 * 1000 };

/**
 * Always answers the same way, whether or not the address can sign in, and never waits for the mail:
 * only an address that can sign in is mailed, so the wait would tell which ones can.
 */
export async function POST(req: Request) {
  if (!isSameOrigin(req)) return new Response("Bad origin", { status: 403 });
  // Dark under Codefox: Admin carries its own email link.
  if (!signInDoors().magicLink) return Response.redirect(new URL("/login?error=not_configured", env().BASE_URL), 303);
  if (!rateLimit("sechura.magic.ip", clientIp(req.headers) ?? "unknown", IP_LIMIT))
    return new Response("Too many requests. Try again in a few minutes.", { status: 429, headers: { "retry-after": "60", "cache-control": "no-store" } });
  const form = await req.formData().catch(() => null);
  if (!form) return new Response("Invalid form", { status: 400 });
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const link = email ? await requestMagicLink(email, allowedEmailDomains()) : null;
  if (link) {
    const url = `${env().BASE_URL}/login/magic?token=${encodeURIComponent(link.token)}`;
    void sendMail({
      to: email, emailType: "magic_link",
      subject: `Your ${PRODUCT_NAME} sign-in link`,
      text: `Sign in to ${PRODUCT_NAME}:\n\n${url}\n\nThe link works once and expires in 15 minutes. If you didn't ask for it, ignore this email.`,
      html: `<p>Sign in to ${PRODUCT_NAME}:</p><p><a href="${url}">Sign in</a></p><p>The link works once and expires in 15 minutes. If you didn't ask for it, ignore this email.</p>`,
      // The code alone: a mail server's refusal quotes the address.
    }).catch((e) => logError("[auth] a staff sign-in link could not be sent", (e as { code?: unknown } | null)?.code ?? "no code"));
  }
  return Response.redirect(new URL("/login?sent=1", env().BASE_URL), 303);
}
