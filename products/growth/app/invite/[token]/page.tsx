import type { Metadata } from "next";
import Link from "next/link";
import { MIN_PASSWORD_LENGTH } from "@codefox/shared/auth/password.ts";
import { ROLE_COPY } from "@codefox/shared/access/copy.ts";
import { isRole } from "@codefox/shared/access/membership.ts";
import { GrowthLockup } from "@/components/shell/lockup";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
import { findLiveInvite } from "@/lib/auth/invite";
import { HEAD } from "@/lib/brand/head";
import { companyName } from "@/lib/company/name";
import { getDb } from "@/lib/db/client";
import { DEAD_LINK } from "@/lib/public/dead-link";
import { AcceptInviteForm } from "./AcceptInviteForm";
import "../../login/sign-in.css";

export const metadata: Metadata = { title: "Accept your invitation" };
// A link is live until it is used, withdrawn or lapses: never prerendered or cached.
export const dynamic = "force-dynamic";

/**
 * The acceptance checks the link again in one statement, so a link that dies in between is refused there too. A
 * dead link of any kind reads the same, so nothing tells a prober which it was.
 */
export default async function AcceptInvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = getDb();
  const invite = await findLiveInvite(db, token);
  const brand = (
    <span className="growth-sign-in-brand">
      <GrowthLockup />
    </span>
  );
  if (!invite) {
    return (
      <SignInScreen
        brand={brand}
        anchor="top"
        title={DEAD_LINK.title}
        intro={DEAD_LINK.body("invite")}
        fox
      >
        <Link className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit" href="/login">
          Go to sign in
        </Link>
      </SignInScreen>
    );
  }
  const level = isRole(invite.role) ? ROLE_COPY[invite.role].label.toLowerCase() : ROLE_COPY.member.label.toLowerCase();
  return (
    <SignInScreen brand={brand} anchor="top" title={`Join ${await companyName(db)} on ${HEAD.name}`}>
      <p className="fx-screen-body">
        You were invited as <strong>{invite.email}</strong>, and you {level} {HEAD.name}. Choose a name and a password, and you are in.
      </p>
      <AcceptInviteForm token={token} minLength={MIN_PASSWORD_LENGTH} />
    </SignInScreen>
  );
}
