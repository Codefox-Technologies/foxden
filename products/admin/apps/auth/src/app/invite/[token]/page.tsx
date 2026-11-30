
import { Button } from "@brand/react/controls";
import { Alert } from "@brand/react/Notice";
import { AuthShell } from "@/components/auth-shell";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { suiteLinks } from "@codefox/shared/apps/registry.ts";
import { appDisplayName } from "@/components/app-mark";
import { db } from "@/db/client";
import { getCurrentIdentity } from "@/lib/session";
import { signInDoors } from "@/modules/signin/doors";
import { REFUSAL_COPY } from "@/modules/signin/service";
import { GoogleMark, MicrosoftMark } from "@brand/react/icons";
import { findValidInvitation, InvitationRefused } from "@/modules/invitations/service";
import { getOrg } from "@/modules/orgs/service";
import { levelLabel } from "@/lib/access-words";

export const metadata = { title: "Your invitation" };

/** Where a new person lands once signed in: their Access tab, which lists and opens the products they were given. */
const AFTER_SIGN_IN = "/profile/access";
export const dynamic = "force-dynamic";

/**
 * Where an invitation link lands.
 *
 * **This page is the half of invitations that was missing.** `createInvitation`
 * has always returned a `/invite/<token>` URL for an admin to send, and nothing
 * served that path — every invitation ever issued led to a 404. The console
 * said "send this link", and the link did not work.
 *
 * It is deliberately not an "accept" button. Acceptance is a consequence of
 * signing in as the named address — `signInWithSso` and `signInWithEmail`
 * both look for a pending invitation and apply its grants — so a button here
 * would be a second way to accept that could disagree with the first. What the
 * page owes the invitee is what the token can prove: that the invitation is
 * real, who it is for, and what it will give them, before they hand an identity
 * provider anything.
 *
 * Every way in carries the token (`invite`), so a sign-in that comes back as another address is refused as the
 * wrong account for this invitation and lands here again, `?refused=invitation_email_mismatch`, naming the address
 * to use (`modules/signin/invitation-address.ts`). Google and Microsoft are asked for their account picker, so the
 * second try is not the same account again.
 *
 * The token is therefore **read, never burned, here**. A visit must not consume
 * an invitation: mail scanners fetch links, and a guest who opens the mail
 * twice is not an attack.
 */
export default async function InvitePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await params;
  const query = (await searchParams) ?? {};
  const wrongAccount = query.refused === "invitation_email_mismatch";

  let invitation: Awaited<ReturnType<typeof findValidInvitation>>;
  try {
    invitation = await findValidInvitation(db, token);
  } catch (error) {
    // `InvitationRefused` carries copy written for the invitee — used, expired,
    // withdrawn — and each has a different next action. Anything else is a bug
    // and gets the generic line rather than an internal message.
    const message =
      error instanceof InvitationRefused
        ? error.message
        : "That invitation link could not be read. Ask whoever invited you for a new one.";
    // No dock: a link that no longer works says nothing about what this server runs to whoever holds it.
    return (
      <AuthShell dock={[]}>
        <h1 className="mt-9 text-3xl font-semibold tracking-tight text-fg">
          This invitation is no longer valid
        </h1>
        <div role="alert" className="mt-6 rounded-lg border border-bad/40 bg-bad/10 px-4 py-3.5">
          <p className="text-sm leading-relaxed text-muted-fg">{message}</p>
        </div>
        <p className="mt-8 text-xs leading-relaxed text-faint-fg">
          Invitation links expire after seven days and can be used once.
        </p>
      </AuthShell>
    );
  }

  const org = await getOrg(db, invitation.orgId);
  // The dock shows the apps this invitation gives, not every app on the server.
  const granted = new Set(invitation.apps.map((a) => a.app));
  const dock = suiteLinks("management", process.env).filter((link) => granted.has(link.id));
  // What the sign-in page shows: set up on Connections and switched on by the Owner.
  const { google: googleReady, entra: entraReady, email: emailReady } = await signInDoors(db);
  // Somebody else is signed in on this browser: say whose invitation this is, and offer to sign them out first.
  const signedIn = await getCurrentIdentity().catch(() => null);
  const someoneElse =
    signedIn && signedIn.email.trim().toLowerCase() !== invitation.email.trim().toLowerCase() ? signedIn : null;
  const start = (provider: "google" | "entra") =>
    `/api/auth/${provider}/start?switch=1&next=${AFTER_SIGN_IN}&invite=${encodeURIComponent(token)}`;

  return (
    <AuthShell dock={dock}>
      <h1 className="mt-9 text-3xl font-semibold tracking-tight text-fg">
        You&rsquo;ve been invited
      </h1>
      <p className="mt-2.5 text-sm leading-relaxed text-muted-fg">
        {invitation.name ? `${invitation.name}, this` : "This"} invitation joins{" "}
        <span className="text-fg">{org?.name ?? invitation.orgId}</span>.
      </p>

      {/* Somebody else still signed in here is told so below, with the one way on: signing out. */}
      {wrongAccount && !someoneElse && (
        <Alert tone="danger" live="assertive" className="mt-6" title={REFUSAL_COPY.invitation_email_mismatch.title}>
          This invitation is for <span className="font-medium text-fg">{invitation.email}</span>, and you signed in
          with a different account. Sign in again below and choose {invitation.email}.
        </Alert>
      )}

      <dl className="mt-7 space-y-3 rounded-lg border border-line bg-surface px-4 py-4">
        <div className="flex items-baseline justify-between gap-4">
          <dt className="shrink-0 text-xs text-faint-fg">Issued to</dt>
          <dd className="font-mono text-xs text-fg">{invitation.email}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-4">
          <dt className="shrink-0 text-xs text-faint-fg">Access granted</dt>
          <dd className="text-right font-mono text-xs text-fg">
            {invitation.apps.length === 0 ? (
              <span className="text-faint-fg">none yet</span>
            ) : (
              invitation.apps.map((a) => (
                <div key={`${a.app}:${a.role}`}>
                  {appDisplayName(a.app as AppId)}: {levelLabel(a.app, a.role)}
                </div>
              ))
            )}
          </dd>
        </div>
      </dl>

      {someoneElse ? (
        <>
          <Alert className="mt-6" title={`You’re signed in as ${someoneElse.name ?? someoneElse.email}`}>
            This invitation is for {invitation.email}, not {someoneElse.email}. Sign out first, then sign in as{" "}
            {invitation.email} to accept it.
          </Alert>
          <form action="/api/auth/signout" method="post" className="mt-4">
            <input type="hidden" name="next" value={`/invite/${token}`} />
            <Button type="submit" className="w-full">
              Sign out and continue as {invitation.email}
            </Button>
          </form>
        </>
      ) : (
        <>
          {/* The address is the whole point of the check that happens on accept:
              the apps above were authorized for that person, and a forwarded link
              must not hand them to whoever it was pasted to. Saying so here means
              the refusal later is expected rather than baffling. */}
          <p className="mt-4 text-xs leading-relaxed text-faint-fg">
            Sign in as <span className="text-muted-fg">{invitation.email}</span>: this invitation
            only works for that address.
          </p>

          {googleReady && (
            <a
              href={start("google")}
              className="mt-6 flex w-full items-center justify-center gap-3 rounded-lg border border-line-strong bg-surface px-4 py-3 text-sm font-medium text-fg fx-press hover:bg-surface-2"
            >
              <GoogleMark />
              Continue with Google
            </a>
          )}

          {entraReady && (
            <a
              href={start("entra")}
              className={`${googleReady ? "mt-3" : "mt-6"} flex w-full items-center justify-center gap-3 rounded-lg border border-line-strong bg-surface px-4 py-3 text-sm font-medium text-fg fx-press hover:bg-surface-2`}
            >
              <MicrosoftMark />
              Continue with Microsoft
            </a>
          )}

          {emailReady && (
            <form action="/api/auth/email/start" method="post" className={googleReady || entraReady ? "mt-3" : "mt-6"}>
              <input type="hidden" name="email" value={invitation.email} />
              <input type="hidden" name="next" value={AFTER_SIGN_IN} />
              <input type="hidden" name="invite" value={token} />
              <Button
                type="submit"
                className="mt-3 w-full"
              >
                Email me a sign-in link
              </Button>
            </form>
          )}

          {!googleReady && !entraReady && !emailReady && (
            <div className="mt-6 rounded-lg border border-warn/30 bg-warn/10 px-4 py-3.5">
              <p className="text-sm font-medium text-warn">Sign-in is not set up yet</p>
              <p className="mt-1 text-xs leading-relaxed text-muted-fg">
                Your invitation is valid, but this server cannot sign anyone in yet. Tell whoever
                invited you.
              </p>
            </div>
          )}
        </>
      )}

      <p className="mt-8 text-xs leading-relaxed text-faint-fg">
        Accepting joins the workspace. Most invitations do not include access to Admin: that is
        given separately and checked every time.
      </p>
    </AuthShell>
  );
}
