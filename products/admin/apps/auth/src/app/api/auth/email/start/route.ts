import { isEmailAddress } from "@codefox/shared/email/address.ts";
import { clientIp } from "@codefox/shared/http/client-ip.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { after, NextResponse } from "next/server";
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
import { getAsked, setAsked } from "@/lib/asked-cookie";
import { waitUntil, withAsk } from "@/modules/signin/asked";

/**
 * A POST, because it sends mail to an address the caller names: an `<img src>` on another site must not reach
 * it. The mail goes to the address, never to the requester, and issuing is rate-limited per address.
 * The response is **always the same** on every non-configuration path: see `issueSignInLink`. Everything that
 * depends on whose the address is runs after it, so neither the answer nor its time tells who has an account;
 * a mail that could not be sent is said in the server log only.
 * `?sent=again` depends only on what this browser asked for, so it is said of every address alike.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const back = (path: string) => NextResponse.redirect(appUrl(path), 303);

  const config = emailSignInConfig();
  if (!config) return back("/signin?error=email_not_configured");

  const form = await request.formData().catch(() => null);
  const email = typeof form?.get("email") === "string" ? (form.get("email") as string) : "";

  // Shape only, which the caller can see for themselves. From here on a rejected address must look exactly like
  // an accepted one.
  if (!isEmailAddress(email.trim())) {
    return back("/signin?error=email_invalid");
  }

  // On an invitation's page any address but the invited one is the wrong account: it is said on the page and
  // nothing is mailed. The page already names the invited address, so nothing new is learned.
  const invite = inviteToken(form?.get("invite"));
  if (invite && (await wrongAccountForInvitation(db, invite, email))) return back(invitationMismatchPath(invite));

  // Nothing is sent, whoever the address belongs to.
  const asked = await getAsked();
  if (waitUntil(asked, email)) return back("/signin?sent=again");
  await setAsked(withAsk(asked, email));

  await pruneExpiredSignInLinks(db).catch(() => {});
  const [home] = await db.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, env().HOME_ORG_ID)).limit(1);
  // A logo only from an https origin: a mail client fetches it, and would refuse or warn about anything else.
  const brand = await getOrgBrand(db, env().HOME_ORG_ID).catch(() => null);
  const logo = brand?.logo && config.origin.startsWith("https://") ? logoUrl(brand.logo.sha256, config.origin) : null;
  const next = safeReturnPath(typeof form?.get("next") === "string" ? form.get("next") as string : null);
  const meta = {
    ip: clientIp(request, { hop: "first" }) ?? null,
    userAgent: request.headers.get("user-agent"),
  };

  after(async () => {
    try {
      const outcome = await issueSignInLink(
        db,
        email,
        meta,
        // The mail names the company, not the vendor. It is about Admin only when the sign-in is to the console.
        (to, url) =>
          sendSignInLink(to, url, {
            orgName: home?.name,
            forConsole: !isIdentitySignInNext(next),
            brand: brand ? { accent: brand.accent, logoUrl: logo } : null,
          }),
        config.origin,
        next,
      );
      if (outcome.status === "send_failed") console.error(`[signin] email delivery failed: ${outcome.detail}`);
      if (outcome.status === "suppressed") {
        console.warn(`[signin] email link suppressed for @${domainOf(email)}: ${outcome.reason}`);
      }
    } catch (error) {
      // Its name alone: a failed statement's message quotes the address.
      console.error(`[signin] a sign-in link could not be made: ${error instanceof Error ? error.name : "unknown error"}`);
    }
  });

  return back("/signin?sent=1");
}

function domainOf(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1);
}
