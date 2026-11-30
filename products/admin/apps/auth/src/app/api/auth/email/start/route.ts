import { clientIp } from "@codefox/shared/http/client-ip.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { emailSignInConfig, env } from "@/config/env";
import { orgs } from "@/db/schema";
import { appUrl } from "@/lib/app-url";
import { inviteToken } from "@/lib/oauth-cookie";
import { isIdentitySignInNext } from "@/lib/signin-next";
import { db } from "@/db/client";
import { getOrgBrand, logoUrl } from "@/modules/brand/service";
import { sendSignInLink } from "@/modules/email/send";
import { invitationMismatchPath, wrongAccountForInvitation } from "@/modules/signin/invitation-address";
import { issueSignInLink, pruneExpiredSignInLinks } from "@/modules/signin/email";

/**
 * Request an email sign-in link.
 *
 * **POST, unlike the Google start route.** That one is a GET because it only
 * redirects; this one causes mail to be sent to an address the caller names, so
 * it must not be reachable by an `<img src>` on some other site. The form that
 * posts here is same-origin, and `SameSite=Lax` on every cookie this app sets
 * means a cross-site POST arrives with no session — but the real protection is
 * that the request does nothing an attacker benefits from: the mail goes to the
 * address, never to the requester, and issuing is rate-limited per address.
 *
 * The response is **always the same** on every non-configuration path. See the
 * enumeration note in `issueSignInLink`.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const back = (path: string) => NextResponse.redirect(appUrl(path), 303);

  const config = emailSignInConfig();
  if (!config) return back("/signin?error=email_not_configured");

  const form = await request.formData().catch(() => null);
  const email = typeof form?.get("email") === "string" ? (form.get("email") as string) : "";

  // Shape check only. A rejected address must look exactly like an accepted one
  // from here on, so this is the last point at which the two paths differ, and
  // it differs on something the caller can see for themselves.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return back("/signin?error=email_invalid");
  }

  // Sent from an invitation's page, which posts the invited address: any other is the wrong account for it, said on
  // its page, and nothing is mailed. The invited address learns nothing new here: the page already names it.
  const invite = inviteToken(form?.get("invite"));
  if (invite && (await wrongAccountForInvitation(db, invite, email))) return back(invitationMismatchPath(invite));

  await pruneExpiredSignInLinks(db).catch(() => {});
  const [home] = await db.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, env().HOME_ORG_ID)).limit(1);
  // The company's colour and logo (Company), worn over Admin's look. A logo only from an https origin: a mail
  // client fetches it, and would refuse or warn about anything else.
  const brand = await getOrgBrand(db, env().HOME_ORG_ID).catch(() => null);
  const logo = brand?.logo && config.origin.startsWith("https://") ? logoUrl(brand.logo.sha256, config.origin) : null;
  const next = safeReturnPath(typeof form?.get("next") === "string" ? form.get("next") as string : null);
  const outcome = await issueSignInLink(
    db,
    email,
    {
      ip: clientIp(request, { hop: "first" }) ?? null,
      userAgent: request.headers.get("user-agent"),
    },
    // The mail names the company running this console, not the vendor (a customer's own install). It is about
    // Admin only when the sign-in is to the console; an invitee or a product's sign-in is going to the company's apps.
    (to, url) =>
      sendSignInLink(to, url, {
        orgName: home?.name,
        forConsole: !isIdentitySignInNext(next),
        brand: brand ? { accent: brand.accent, logoUrl: logo } : null,
      }),
    config.origin,
    next,
  );

  if (outcome.status === "send_failed") {
    // An operator can fix a delivery failure; a user told "check your inbox"
    // for a mail that was never sent cannot. So this one is *not* collapsed
    // into the uniform response — it is a property of our mail provider, not of
    // whether the address exists.
    console.error(`[signin] email delivery failed: ${outcome.detail}`);
    return back("/signin?error=email_send_failed");
  }

  if (outcome.status === "suppressed") {
    // Server-side only. The browser gets the same page as a success.
    console.warn(`[signin] email link suppressed for @${domainOf(email)}: ${outcome.reason}`);
  }

  return back("/signin?sent=1");
}

/** Local, for a log line — see the same helper in the Google callback. */
function domainOf(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1);
}
