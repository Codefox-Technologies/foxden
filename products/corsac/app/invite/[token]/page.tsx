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

// An invite is live until it is used or expires: never prerender or cache.
export const dynamic = "force-dynamic";

/**
 * This only decides which screen to draw; consumeInvite re-checks the token atomically on submit. Unknown,
 * expired, revoked and used tokens all land on the same screen, so a prober learns nothing.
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

  // The intro carries a <strong>, which the card's `intro` (a string) cannot.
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
