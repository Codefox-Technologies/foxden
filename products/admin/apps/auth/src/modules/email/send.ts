import { emailSignInConfig } from "@/config/env";
import { composeEmail } from "@codefox/shared/email/compose.ts";
import { LINK_FALLBACK, productEmailBrand } from "@codefox/shared/email/shell.ts";
import { ResendError, sendResendEmail } from "@codefox/shared/email/resend.ts";

/**
 * The one mail this service sends.
 *
 * Sent through the suite's Resend driver (`@codefox/shared/email/resend`, one
 * `fetch`) rather than the SDK: the dependency would be a third package on a
 * login path for one POST.
 *
 * **Nothing user-supplied is interpolated into the HTML.** The only variable
 * parts are a URL this service built from `APP_ORIGIN` and a token it just
 * generated; the address is used as an envelope field, never as body content.
 * That is deliberate — an address is attacker-chosen, and a sign-in mail that
 * echoes it is a way to have Codefox's own domain deliver someone else's markup.
 * The one other part is the home organization's name, which an owner sets: the
 * mail names the company running this console, so a customer's own install does
 * not sign its mail "Codefox". It is escaped all the same.
 */

export interface SendResult {
  ok: boolean;
  /** For the server log only. Never rendered — it can carry provider text. */
  detail?: string;
}

/** True when the return path is a product's authorize request: the person is signing in to an app, not to the console. */
export function isProductSignIn(next: string | null | undefined): boolean {
  return typeof next === "string" && /^\/api\/authorize(\?|$)/.test(next);
}

export async function sendSignInLink(to: string, url: string, orgName = "Codefox", forProduct = false): Promise<SendResult> {
  const config = emailSignInConfig();
  if (!config) return { ok: false, detail: "email sign-in is not configured" };

  try {
    await sendResendEmail(
      {
        from: config.from,
        to: [to],
        subject: forProduct ? `Your ${orgName} sign-in link` : `Your ${orgName} Admin sign-in link`,
        ...signInMail(url, orgName, forProduct),
      },
      // A hung mail provider must not hold an unauthenticated request open.
      // Ten seconds is well past Resend's normal latency and well short of a
      // proxy timeout, so a slow provider reads as "couldn't send" here rather
      // than as a 502 with no explanation upstream.
      { apiKey: config.apiKey, timeoutMs: 10_000 },
    );
    return { ok: true };
  } catch (error) {
    if (error instanceof ResendError && error.status !== undefined) {
      return { ok: false, detail: `resend responded ${error.status}: ${error.body}` };
    }
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Both parts of the mail, from one description (`composeEmail`, the suite's one mail), in the machine look
 * Admin wears. Only the console's own words live here. The wordmark is live text rather than the lockup SVG:
 * Gmail strips inline SVG outright and the machine lockups ship no raster master. No byline: a customer's
 * install signs its mail with its own name.
 */
export function signInMail(url: string, orgName: string, forProduct = false): { html: string; text: string } {
  return composeEmail({
    brand: productEmailBrand("machine", { name: orgName, descriptor: forProduct ? undefined : "Admin" }),
    preheader: "Your sign-in link works once and expires in 10 minutes.",
    title: forProduct ? `Sign in to ${orgName}` : `Sign in to ${orgName} Admin`,
    body: ["Use the button below to finish signing in. It works once and expires in 10 minutes."],
    action: { url, label: "Sign in", fallbackLabel: LINK_FALLBACK },
    footer: ["If you didn\u2019t ask to sign in, ignore this email. Nothing has changed, and nobody can use the link without this email."],
  });
}

export const signInText = (url: string, orgName: string): string => signInMail(url, orgName).text;
export const signInHtml = (url: string, orgName: string): string => signInMail(url, orgName).html;
