import type { Metadata } from "next";
import Link from "next/link";
import { and, eq, gt, isNull } from "drizzle-orm";
import { ScreenBrand } from "@/components/brand/BrandScreen";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth";
import { db } from "@/lib/db/client";
import { userInvites } from "@/lib/db/schema";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
import AcceptInviteForm from "./AcceptInviteForm";
import { orgName } from "@/lib/config/org";

export const metadata: Metadata = { title: "Accept your invitation" };

// An invite is live until it is used or expires — never prerender or cache.
export const dynamic = "force-dynamic";

/**
 * Public invite acceptance. The pre-flight below only decides which screen
 * to render; consumeInvite re-checks the token atomically when the form is
 * submitted, so a link that dies in between is refused there too. Unknown,
 * expired, revoked and already-used tokens all land on the SAME screen — nothing
 * here tells a prober which of the three they hit.
 */
export default async function AcceptInvitePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const [invite] = await db
    .select({ email: userInvites.email })
    .from(userInvites)
    .where(
      and(
        eq(userInvites.tokenHash, sha256Hex(token)),
        isNull(userInvites.usedAt),
        isNull(userInvites.revokedAt),
        gt(userInvites.expiresAt, new Date()),
      ),
    )
    .limit(1);

  if (!invite) {
    return (
      <SignInScreen
        anchor="top"
        brand={<ScreenBrand />}
        title="This invitation link is no longer valid"
        intro="Invitation links work once and stop working after a while. Ask whoever invited you to send a new one."
        footer={<Link href="/login">Go to sign in</Link>}
      />
    );
  }

  // The intro carries a <strong>, which the card's `intro` (a string) cannot,
  // so it rides in the children slot with the card's own body class.
  return (
    <SignInScreen anchor="top" brand={<ScreenBrand />} title={`Join ${orgName()} on Corsac Sign`}>
      <p className="fx-screen-body">
        You were invited as <strong>{invite.email}</strong>. Choose a name and a password to
        activate your account. That is the whole setup.
      </p>
      <AcceptInviteForm token={token} minLength={MIN_PASSWORD_LENGTH} />
    </SignInScreen>
  );
}
