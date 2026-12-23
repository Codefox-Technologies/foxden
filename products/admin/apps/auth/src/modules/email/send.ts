import { emailSignInConfig } from "@/config/env";
import { composeEmail } from "@codefox/shared/email/compose.ts";
import { LINK_FALLBACK, productEmailBrand, resolveEmailBrand } from "@codefox/shared/email/shell.ts";
import { ResendError, sendResendEmail } from "@codefox/shared/email/resend.ts";

/**
 * **Nothing the requester supplied goes into the sign-in mail.** Its variable parts are a URL built from
 * `APP_ORIGIN` and a fresh token; the address is only an envelope field, because it is attacker-chosen and an
 * echo would have our domain deliver somebody else's markup. The company's name and brand are set by an Owner
 * and are escaped all the same.
 */

export interface SendResult {
  ok: boolean;
  /** For the server log only. Never rendered: it can carry provider text. */
  detail?: string;
}

interface SignInMailOptions {
  orgName?: string | null;
  /** False when the person is on their way to their products: the mail is then about the company, not Admin. */
  forConsole: boolean;
  brand?: { accent: string | null; logoUrl: string | null } | null;
}

/** Before the Owner has named the company: the suite's name, never the vendor's. */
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
      { apiKey: config.apiKey, timeoutMs: 10_000 },
    );
    return { ok: true };
  } catch (error) {
    if (error instanceof ResendError && error.status !== undefined) {
      // Not the body: a refusal can quote the address, and this is logged.
      return { ok: false, detail: `resend responded ${error.status}` };
    }
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

export function signInSubject(orgName: string, forConsole = true): string {
  return forConsole ? `Your ${orgName} Admin sign-in link` : `Your ${orgName} sign-in link`;
}

/**
 * The wordmark is live text: Gmail strips inline SVG. No byline: a customer's install signs its mail with its
 * own name.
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

export interface InvitationMail {
  /**
   * `invitation`: a new person, the link is theirs alone. `access`: somebody who already has an account was
   * given more.
   */
  kind: "invitation" | "access";
  products: readonly string[];
  /** Resend's idempotency key: the same invitation is never delivered twice, whatever retries. */
  key: string;
}

export type InvitationMailer = (to: string, url: string, mail: InvitationMail) => Promise<SendResult>;

interface InvitationMailContext {
  /** Their name, or their address. */
  inviter: string;
  orgName?: string | null;
  brand?: { accent: string | null; logoUrl: string | null } | null;
}

/** Resend's default limit is two requests a second for one key. */
const SEND_GAP_MS = 550;

/**
 * Null when this server has no mail sender: the caller says so and hands over the links. Called only by the
 * Owner's own press of a button that says it emails people (`modules/invitations/bring-in.ts`). The inviter's
 * and company's names go through `composeEmail`, which escapes them, and the recipient's address never appears
 * in the body.
 */
export function invitationMailer(context: InvitationMailContext): InvitationMailer | null {
  const config = emailSignInConfig();
  if (!config) return null;
  const orgName = context.orgName || UNNAMED;
  let last = 0;
  return async (to, url, mail) => {
    const wait = last + SEND_GAP_MS - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    last = Date.now();
    try {
      await sendResendEmail(
        { from: config.from, to: [to], subject: invitationSubject(context.inviter, orgName, mail.kind), ...invitationMail(url, orgName, context, mail) },
        { apiKey: config.apiKey, timeoutMs: 10_000, idempotencyKey: mail.key },
      );
      return { ok: true };
    } catch (error) {
      if (error instanceof ResendError && error.status !== undefined) {
        return { ok: false, detail: `resend responded ${error.status}: ${error.body}` };
      }
      return { ok: false, detail: error instanceof Error ? error.message : String(error) };
    }
  };
}

export function invitationSubject(inviter: string, orgName: string, kind: InvitationMail["kind"]): string {
  return kind === "invitation" ? `${inviter} invited you to ${orgName}` : `${inviter} gave you more access at ${orgName}`;
}

export function invitationMail(
  url: string,
  orgName: string,
  context: Pick<InvitationMailContext, "inviter" | "brand">,
  mail: Pick<InvitationMail, "kind" | "products">,
): { html: string; text: string } {
  const look = productEmailBrand("machine", { name: orgName });
  const brand = context.brand;
  const invited = mail.kind === "invitation";
  return composeEmail({
    brand: resolveEmailBrand(brand ? { name: orgName, accent: brand.accent, logoUrl: brand.logoUrl } : null, look),
    preheader: invited ? `${context.inviter} invited you to ${orgName}’s apps on Foxden.` : `${context.inviter} gave you access to more of ${orgName}’s apps.`,
    title: invited ? `Join ${orgName}` : `More access at ${orgName}`,
    body: [
      invited
        ? `${context.inviter} invited you to ${orgName}’s apps on Foxden. Use the button below to accept and sign in. The invitation is for this email address and can be used for 7 days.`
        : `${context.inviter} gave you access to more of ${orgName}’s apps on Foxden. Sign in as usual to open them.`,
      ...(mail.products.length > 0 ? [{ heading: "You can use" }, { list: mail.products }] : []),
    ],
    action: { url, label: invited ? "Accept and sign in" : "Sign in", fallbackLabel: LINK_FALLBACK },
    footer: [
      invited
        ? "If you did not expect this invitation, ignore this email. Nothing happens until somebody signs in with this address."
        : "If you did not expect this, tell an Owner of your company. Nothing else about your account has changed.",
    ],
  });
}
