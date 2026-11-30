import { Button, Input, buttonClass } from "@brand/react/controls";
import { GoogleMark, MicrosoftMark } from "@brand/react/icons";
import { Alert } from "@brand/react/Notice";
import { ProductLockup } from "@brand/react/Lockup";
import { SignInScreen } from "@brand/react/SignInScreen";
import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { orgs } from "@/db/schema";
import { getCurrentAdmin, getCurrentIdentity } from "@/lib/session";
import { consoleLinks } from "@/lib/console-apps";
import { isIdentitySignInNext } from "@/lib/signin-next";
import { grantsForIdentity } from "@/modules/grants/service";
import type { AuthIdentitySession } from "@/modules/sessions/service";
import { signInDoors } from "@/modules/signin/doors";
import { REFUSAL_COPY, type SignInRefusal } from "@/modules/signin/service";
import { setupLinkStillOpen } from "@/modules/signin/setup-link";
import { demoDoorEmail, demoPersonas } from "@/modules/signin/demo-door";

export const metadata = { title: "Sign in" };

/**
 * The console's front door, on the suite's standing sign-in card
 * (`SignInScreen`). The card, the lockup block, the title, the intro and the
 * foot are the shared ones; the middle comes through the children slot, the
 * same escape hatch Culpeo signs in through.
 *
 * **There is still no password field, and there will not be one.** Two
 * identity providers, Google and Microsoft (Entra ID), each drawn only when
 * configured, and a single-use link by mail; the credential is control of the
 * mailbox, and nothing reusable is stored. The email door exists because an
 * OAuth client that does not list this origin's redirect URI locks out every
 * administrator, including the one who would register it. That door is a
 * magic-link sender, not the component's password form, and the provider
 * entries carry their marks, so none of the three can travel through the
 * component's `sso` or `form` props: they stay here, drawn by this page.
 *
 * The providers are rendered first: they are the paths that produce an
 * `sso_links` binding, and the email path deliberately never does.
 *
 * The error copy is the substantive part of this page. Eight unrelated things
 * can refuse a sign-in here and each has a different next action; collapsing
 * them into "access denied" sends all eight to the same support channel. Each
 * is a titled `Alert` rather than the shared screen's one-line refusal for the
 * same reason, so the alerts stay in the children slot too.
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const next = safeReturnPath(single(params.next));
  // `reauth=1`: a product asked for a fresh sign-in (amendment S4), so a live session is not waved through.
  const reauth = single(params.reauth) === "1";
  if (!reauth && (await getCurrentAdmin())) redirect(next ?? "/");
  // Signed in with no level in Admin (back from a product, or just refused the console): the card names them, opens
  // the products they can use and offers a sign-out, never the sign-in doors again. A flow any identity may finish
  // (a product's sign-in, their profile) goes straight on.
  const person = reauth ? null : await getCurrentIdentity();
  if (person && next && isIdentitySignInNext(next)) redirect(next);
  if (person) return signedInWithoutConsole(person, single(params.refused));
  // Each provider shows when it is set up on Connections and the Owner switched it on (Sign-in → Ways to sign in).
  const doors = await signInDoors(db);
  const googleConfigured = doors.google;
  const entraConfigured = doors.entra;
  const configured = googleConfigured || entraConfigured;
  const emailConfigured = doors.email;
  // The playground's shared demo only (`ADMIN_DEMO_SIGNIN_EMAIL`): one button, first, that signs a visitor in as its demo person.
  const demoDoor = demoDoorEmail() !== null;
  const personas = demoPersonas();
  // Read only to say so below. A database that does not answer must not take the sign-in page down with it.
  const setupLinkOpen = await setupLinkStillOpen(db).catch(() => false);
  const nextQuery = [reauth ? "reauth=1" : "", next ? `next=${encodeURIComponent(next)}` : ""].filter(Boolean).join("&");
  const forProduct = isIdentitySignInNext(next);
  const refusal = single(params.refused);
  const error = single(params.error);
  const signedOut = single(params.signed_out) === "1";
  const sent = single(params.sent) === "1";

  const message = refusal ? REFUSAL_COPY[refusal as SignInRefusal] : errorCopy(error);
  const home = await homeName();

  return (
    <SignInScreen
      brand={<ProductLockup app="management" height={28} ground="light" />}
      title={home ? `Welcome to ${home}` : "Welcome to your Foxden"}
      intro={forProduct ? "Sign in once for all of your company's apps." : "Your products, people and workspace settings, together."}
      fox
      footer={forProduct
        ? "Access to each app is granted per person and checked on every request."
        : "Access to this console is granted per person and checked on every request. Having an account is not enough."}
    >
      {sent && (
        <Alert tone="success" className="mt-6 text-left" title="Check your inbox">
          If that address has an account here, a link is on its way. It works once and
          expires in ten minutes.
        </Alert>
      )}

      {signedOut && <Alert className="mt-6 text-left">You&rsquo;ve been signed out.</Alert>}

      {message && (
        <Alert tone="danger" live="assertive" className="mt-6 text-left" title={message.title}>
          {message.body}
        </Alert>
      )}

      {demoDoor && (
        <>
          <form action="/api/auth/demo" method="post" className="mt-7">
            {next && <input type="hidden" name="next" value={next} />}
            <Button type="submit" className="w-full">
              {personas.length ? "Enter the demo as the Owner" : "Enter the demo"}
            </Button>
            {personas.map((persona) => (
              <Button key={persona.email} type="submit" variant="secondary" name="as" value={persona.email} className="mt-3 w-full">
                Enter as {persona.role}
              </Button>
            ))}
          </form>
          <p className="mt-3 text-left text-xs leading-relaxed text-faint-fg">
            A shared demo company with made-up data, wiped and filled again every night. Everyone who enters
            sees the same workspace, so keep anything real out of it.
          </p>
        </>
      )}

      {googleConfigured && (
        <>
          <a
            href={`/api/auth/google/start${nextQuery ? `?${nextQuery}` : ""}`}
            className={buttonClass({ className: "mt-7 w-full gap-3" })}
          >
            <GoogleMark />
            Continue with Google
          </a>
          <a
            href={`/api/auth/google/start?switch=1${nextQuery ? `&${nextQuery}` : ""}`}
            className="mt-3 block text-center text-xs text-faint-fg underline underline-offset-4 hover:text-muted-fg"
          >
            Use a different Google account
          </a>
        </>
      )}

      {entraConfigured && (
        <>
          <a
            href={`/api/auth/entra/start${nextQuery ? `?${nextQuery}` : ""}`}
            className={buttonClass({ className: `${googleConfigured ? "mt-5" : "mt-7"} w-full gap-3` })}
          >
            <MicrosoftMark />
            Continue with Microsoft
          </a>
          <a
            href={`/api/auth/entra/start?switch=1${nextQuery ? `&${nextQuery}` : ""}`}
            className="mt-3 block text-center text-xs text-faint-fg underline underline-offset-4 hover:text-muted-fg"
          >
            Use a different Microsoft account
          </a>
        </>
      )}

      {emailConfigured && (
        <>
          {configured && (
            <div className="mt-7 flex items-center gap-3" aria-hidden>
              <span className="h-px flex-1 bg-line" />
              <span className="text-xs font-medium text-faint-fg">
                or
              </span>
              <span className="h-px flex-1 bg-line" />
            </div>
          )}

          {/* A plain form POST, so this works with no JavaScript, which
              matters for the one page an administrator reaches when
              something else is already broken. */}
          <form action="/api/auth/email/start" method="post" className={configured ? "mt-5" : "mt-7"}>
            {next && <input type="hidden" name="next" value={next} />}
            <label htmlFor="email" className="block text-left text-xs font-medium text-muted-fg">
              Email sign-in link
            </label>
            <Input
              id="email"
              name="email"
              type="email"
              required
              autoComplete="email"
              spellCheck={false}
              placeholder="you@example.com"
              className="mt-2 w-full"
            />
            <Button
              type="submit"
              className="mt-3 w-full"
            >
              Email me a sign-in link
            </Button>
          </form>
          <p className="mt-3 text-left text-xs leading-relaxed text-faint-fg">
            For people who were invited or already have an account. The link works once and
            expires in ten minutes.
          </p>
        </>
      )}

      {!configured && !emailConfigured && !demoDoor && (
        <Alert tone="warning" className="mt-7 text-left" title="Use your setup link">
          Nobody can sign in here yet: no sign-in by email, Google or Microsoft has been set up.
          Open the setup link the installer printed when it finished. It signs in the first Owner,
          who can then set up sign-in from inside. If you have lost the link, running foxden on
          the server prints it again.
        </Alert>
      )}

      {/* A way to sign in is set up, and nobody has got in by it yet: it may not work (a mistyped mail key). The
          setup link is still open then, and this is the one place a signed-out Owner would learn it. */}
      {(configured || emailConfigured) && setupLinkOpen && (
        <Alert className="mt-6 text-left" title="Your setup link still works">
          The setup link the installer printed still signs in the first Owner. It keeps working until the workspace
          has an Owner and somebody has signed in by email, Google or Microsoft, so a sender or a sign-in app that
          is not right yet cannot lock you out.
        </Alert>
      )}

      {!configured && emailConfigured && (
        <Alert tone="warning" className="mt-6 text-left" title="Google and Microsoft sign-in are unavailable">
          On this deployment. Use the email link above.
        </Alert>
      )}
    </SignInScreen>
  );
}

/**
 * The card for a person who is signed in and holds no level in Admin: who they are, the products they can open
 * (their own live grants, on this server, never every product installed), and a sign-out. No sign-in doors: they
 * are already in, and a second sign-in would only refuse them again.
 */
async function signedInWithoutConsole(person: AuthIdentitySession, refusal: string | null) {
  const message =
    refusal && refusal in REFUSAL_COPY ? REFUSAL_COPY[refusal as SignInRefusal] : REFUSAL_COPY.no_console_access;
  const granted = new Set(
    (await grantsForIdentity(db, person.identityId).catch(() => [])).map((grant) => grant.app),
  );
  const apps = consoleLinks().filter((link) => link.href && !link.current && granted.has(link.id));
  const home = await homeName();

  return (
    <SignInScreen
      brand={<ProductLockup app="management" height={28} ground="light" />}
      title={home ? `Welcome to ${home}` : "Welcome to your Foxden"}
      fox
    >
      <Alert tone="danger" live="assertive" className="mt-6 text-left" title={message.title}>
        {message.body}
      </Alert>

      {apps.length > 0 ? (
        <div className="mt-4 flex flex-wrap gap-2">
          {apps.map((app) => (
            <a key={app.id} href={app.href} className={buttonClass({ className: "grow whitespace-nowrap" })}>
              Open {app.name}
            </a>
          ))}
        </div>
      ) : (
        <p className="mt-4 text-left text-sm leading-relaxed text-muted-fg">
          You have no apps yet. Ask an Owner of your company for access.
        </p>
      )}

      <div className="mt-7 rounded-lg border border-line bg-surface px-4 py-3 text-left">
        <p className="text-xs text-faint-fg">Signed in as</p>
        <p className="mt-0.5 truncate text-sm font-medium text-fg">{person.name ?? person.email}</p>
        {person.name && <p className="truncate text-xs text-muted-fg">{person.email}</p>}
      </div>
      <form action="/api/auth/signout" method="post" className="mt-3">
        <Button type="submit" variant="secondary" className="w-full">
          Sign out
        </Button>
      </form>
    </SignInScreen>
  );
}

/**
 * The company running this console, as its sign-in mail names it (`api/auth/email/start`), once the Owner has
 * named it. A database that does not answer must not take the sign-in page down with it.
 */
async function homeName(): Promise<string | null> {
  const [home] = await db
    .select({ name: orgs.name })
    .from(orgs)
    .where(eq(orgs.id, env().HOME_ORG_ID))
    .limit(1)
    .catch(() => []);
  return home?.name ?? null;
}

function single(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

/**
 * Copy for failures that happen *before* we know who the caller is, so they
 * are about the flow, not about the person. Deliberately vague about causes an
 * unauthenticated visitor should not learn (`bad_signature`-adjacent states),
 * specific about the ones they can act on.
 */
function errorCopy(error: string | null): { title: string; body: string } | null {
  switch (error) {
    case null:
      return null;
    case "cancelled":
      return {
        title: "Sign-in cancelled",
        body: "You declined the sign-in prompt. Try again when you're ready.",
      };
    case "not_configured":
      return {
        title: "Sign-in is not configured",
        body: "That sign-in method has no credentials on this deployment yet.",
      };
    case "state_mismatch":
      return {
        title: "That sign-in link expired",
        body: "Sign-in attempts are valid for ten minutes and can only be used once. Start again.",
      };
    case "email_not_configured":
      return {
        title: "Email sign-in is not configured",
        body: "This deployment has no mail delivery credentials, so it cannot send sign-in links.",
      };
    case "demo_busy":
      return {
        title: "Too many tries",
        body: "That address has entered the demo a lot in the last few minutes. Wait a little and try again.",
      };
    case "demo_not_ready":
      return {
        title: "The demo is being filled",
        body: "Its data is wiped and seeded again every night, and it is not ready yet. Try again in a few minutes.",
      };
    case "email_invalid":
      return {
        title: "That doesn't look like an email address",
        body: "Check the address and try again.",
      };
    case "email_send_failed":
      return {
        title: "The link couldn't be sent",
        body: "Mail delivery failed on our side: this is not about your address. Try again, and check the service logs if it persists.",
      };
    case "microsoft_refused":
      return {
        title: "That Microsoft account can't sign in here",
        body: "Sign in with a work or school account that belongs to your organization (not a guest account), on an email domain your organization has verified with Microsoft. Ask an Owner if you expected access.",
      };
    case "email_unverified":
      return {
        title: "Your Google address isn't verified",
        body: "Verify the address with Google, then try again.",
      };
    default:
      return {
        title: "Sign-in didn't complete",
        body: "Something went wrong talking to the sign-in provider. Try again; if it keeps happening, check the service logs.",
      };
  }
}
