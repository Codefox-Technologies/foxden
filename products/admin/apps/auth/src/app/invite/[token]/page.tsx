
import { Button } from "@brand/react/controls";
import { AuthShell } from "@/components/auth-shell";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { suiteLinks } from "@codefox/shared/apps/registry.ts";
import { appDisplayName } from "@/components/app-mark";
import { db } from "@/db/client";
import { signInDoors } from "@/modules/signin/doors";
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
 * The token is therefore **read, never burned, here**. A visit must not consume
 * an invitation: mail scanners fetch links, and a guest who opens the mail
 * twice is not an attack.
 */
export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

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
    return (
      <AuthShell>
        <h1 className="mt-9 text-3xl font-semibold tracking-tight text-fg">
          This invitation isn&rsquo;t usable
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

  return (
    <AuthShell dock={dock}>
      <h1 className="mt-9 text-3xl font-semibold tracking-tight text-fg">
        You&rsquo;ve been invited
      </h1>
      <p className="mt-2.5 text-sm leading-relaxed text-muted-fg">
        {invitation.name ? `${invitation.name}, this` : "This"} invitation joins{" "}
        <span className="text-fg">{org?.name ?? invitation.orgId}</span>.
      </p>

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
          href={`/api/auth/google/start?next=${AFTER_SIGN_IN}`}
          className="mt-6 flex w-full items-center justify-center gap-3 rounded-lg border border-line-strong bg-surface px-4 py-3 text-sm font-medium text-fg fx-press hover:bg-surface-2"
        >
          <GoogleMark />
          Continue with Google
        </a>
      )}

      {entraReady && (
        <a
          href={`/api/auth/entra/start?next=${AFTER_SIGN_IN}`}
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

      <p className="mt-8 text-xs leading-relaxed text-faint-fg">
        Accepting joins the workspace. Most invitations do not include access to Admin: that is
        given separately and checked every time.
      </p>
    </AuthShell>
  );
}
