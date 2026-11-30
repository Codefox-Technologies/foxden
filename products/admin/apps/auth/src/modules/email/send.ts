import { emailSignInConfig } from "@/config/env";
import { composeEmail } from "@codefox/shared/email/compose.ts";
import { LINK_FALLBACK, productEmailBrand, resolveEmailBrand } from "@codefox/shared/email/shell.ts";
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
 * The other parts are the home organization's name and brand, which an owner sets:
 * the mail names the company running this console and wears its colour and logo,
 * so a customer's own install does not sign its mail "Codefox". The name is
 * escaped all the same, and the shared brand drops a colour that is not one.
 */

export interface SendResult {
  ok: boolean;
  /** For the server log only. Never rendered — it can carry provider text. */
  detail?: string;
}

export interface SignInMailOptions {
  /** The company running this console, once the Owner has named it. */
  orgName?: string | null;
  /**
   * A sign-in to Admin's console. False when the person is on their way to their products (an invitee, a product's
   * sign-in through this service): the mail is then about signing in to the company, not to Admin.
   */
  forConsole: boolean;
  /** The company's colour and logo, set on Company, over Admin's own look (`resolveEmailBrand`). */
  brand?: { accent: string | null; logoUrl: string | null } | null;
}

/** The name a mail speaks in before the Owner has named the company: the suite's, never the vendor's. */
const UNNAMED = "Foxden";

export async function sendSignInLink(to: string, url: string, mail: SignInMailOptions): Promise<SendResult> {
  const config = emailSignInConfig();
  if (!config) return { ok: false, detail: "email sign-in is not configured" };
  const orgName = mail.orgName || UNNAMED;

  try {
    await sendResendEmail(
      {
        from: config.from,
        to: [to],
        subject: signInSubject(orgName, mail.forConsole),
        ...signInMail(url, orgName, mail),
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

/** The subject: Admin's console for an Owner, the company itself for everybody on their way to their products. */
export function signInSubject(orgName: string, forConsole = true): string {
  return forConsole ? `Your ${orgName} Admin sign-in link` : `Your ${orgName} sign-in link`;
}

/**
 * Both parts of the mail, from one description (`composeEmail`, the suite's one mail), in the machine look
 * Admin wears, under the company's own colour and logo where the Owner set them. Only the console's own words
 * live here. The wordmark is live text rather than the lockup SVG: Gmail strips inline SVG outright and the
 * machine lockups ship no raster master. No byline: a customer's install signs its mail with its own name.
 */
export function signInMail(
  url: string,
  orgName: string,
  { forConsole = true, brand = null }: Partial<SignInMailOptions> = {},
): { html: string; text: string } {
  const look = productEmailBrand("machine", { name: orgName, ...(forConsole ? { descriptor: "Admin" } : {}) });
  return composeEmail({
    brand: resolveEmailBrand(brand ? { name: orgName, accent: brand.accent, logoUrl: brand.logoUrl } : null, look),
    preheader: "Your sign-in link works once and expires in 10 minutes.",
    title: forConsole ? `Sign in to ${orgName} Admin` : `Sign in to ${orgName}`,
    body: [
      forConsole
        ? "Use the button below to finish signing in. It works once and expires in 10 minutes."
        : `Use the button below to finish signing in to ${orgName}’s apps on Foxden. It works once and expires in 10 minutes.`,
    ],
    action: { url, label: "Sign in", fallbackLabel: LINK_FALLBACK },
    footer: ["If you didn’t ask to sign in, ignore this email. Nothing has changed, and nobody can use the link without this email."],
  });
}

export const signInText = (url: string, orgName: string): string => signInMail(url, orgName).text;
export const signInHtml = (url: string, orgName: string): string => signInMail(url, orgName).html;
