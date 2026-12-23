import { Button } from "@brand/react/controls";
import { Fox } from "@brand/react/Fox";
import { cookies } from "next/headers";
import { AuthShell } from "@/components/auth-shell";
import { Field, Input } from "@/components/ui";
import { SetupLinkClosed } from "@/components/setup-link-closed";
import { db } from "@/db/client";
import { findByEmail, IDENTITY_NAME_MAX } from "@/modules/identities/service";
import { checkSetupProof, setupLinkAddress, setupLinkStillOpen, setupProofCookieName } from "@/modules/signin/setup-link";

export const metadata = { title: "Set up", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * The setup link's confirm step. It never sees the token, only the proof `GET /welcome` left in an httpOnly
 * cookie, so its address, HTML and form hold nothing secret. The window is read again here, so it never offers
 * a button that would be refused.
 */
export default async function SetupContinuePage() {
  const proof = checkSetupProof((await cookies()).get(setupProofCookieName())?.value);
  const address = setupLinkAddress();
  if (proof !== "ok" || !address || !(await setupLinkStillOpen(db))) {
    return <SetupLinkClosed expired={proof === "expired"} />;
  }
  // The link works until another way in is used, so the Owner may already have a name. It must not stay a
  // required empty field, which makes "Continue as" do nothing. The route leaves a blank name as it was.
  const existingName = (await findByEmail(db, address))?.name?.trim() || "";

  return (
    <AuthShell>
      <Fox moment="welcome" className="mt-9" />
      <h1 className="mt-3 text-2xl font-display font-semibold tracking-tight text-fg">Welcome to your Foxden</h1>
      <p className="mt-2.5 text-sm leading-relaxed text-muted-fg">
        This is the setup link for this server. It signs in its first Owner, and everything else is set up from
        there.
      </p>

      {/* A plain form POST: it works with no JavaScript. */}
      <form action="/api/auth/setup" method="post" className="mt-7">
        <Field label="Your name" hint="How you appear to your team in every app. You can change it later on your profile.">
          <Input
            name="name"
            maxLength={IDENTITY_NAME_MAX}
            required={!existingName}
            defaultValue={existingName}
            autoComplete="name"
            placeholder="Your name"
          />
        </Field>
        <Button type="submit" variant="primary" className="mt-4 w-full">
          Continue as {address}
        </Button>
      </form>

      <p className="mt-9 text-xs leading-relaxed text-faint-fg">
        Keep the setup link to yourself. It stops working once somebody has signed in another way: by an emailed
        link, Google or Microsoft.
      </p>
    </AuthShell>
  );
}
