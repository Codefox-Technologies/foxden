import { mailConfigured } from "@/lib/email/transport";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { redirect } from "next/navigation";
import { codefoxLoginState } from "@/lib/auth/kit";
import { sql } from "drizzle-orm";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { adminHome } from "@codefox/shared/access/directory.ts";
import { noAccessEntry } from "@/packages/brand/react/messages/signIn";
import { PRODUCT_NAME } from "@/lib/product";
import { env, googleOidcConfig, peopleAdminUrl } from "@/lib/config/env";
import { setupComesFirst } from "@codefox/shared/auth/first-owner.ts";
import { firstBoot, providerDoorOpen, signInDoors } from "@/lib/auth/codefox";
import { listIdentityProviders } from "@/lib/auth/identity-providers";
import { one, withReadSnapshot } from "@/lib/db/tx";
import { AuthScreen } from "@/components/brand/AuthScreen";
import { ScreenField, ScreenSubmit } from "@/packages/brand/react/ScreenField";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in" };

const ERRORS: Record<string, string> = {
  not_configured: "That sign-in option isn't set up on this install.",
  cancelled: "Sign-in was cancelled.",
  refused: "That account can't sign in here. Ask a manager to invite you.",
  account_disabled: "That account can't sign in here. Ask a manager if you think it should.",
  setup_required: "This install isn't set up yet. Its owner signs in first.",
  failed: "Sign-in didn't work. Please try again.",
  expired: "That sign-in link has expired or was already used. Ask for a new one.",
  password: "Check your email and password and try again. After several failed attempts, wait 15 minutes.",
};

const SENT = "If that address can sign in here, a link is on its way. It works once, for 15 minutes.";

/** What an install with no workspace yet says, by how its first admin is made (lib/auth/codefox.ts `firstBoot`): nothing where Admin signs people in, since the first of them sets it up. */
const FIRST_BOOT = {
  sign_in: "This install isn't set up yet. Its owner sets it up by signing in first.",
  no_owner: "This install isn't set up yet. An operator names its owner (SEED_OWNER_EMAIL) or runs npm run provision-workspace.",
  password: "This install isn't set up yet. An operator sets it up with npm run provision-workspace.",
} as const;

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const doors = signInDoors();
  const emailLink = doors.magicLink && mailConfigured();
  const [providers, setUp] = await withReadSnapshot(async (tx) => [
    await listIdentityProviders(tx, { enabledOnly: true }),
    Boolean(await one(tx, sql`SELECT 1 FROM workspace LIMIT 1`)),
  ] as const);
  const next = safeReturnPath(sp.next);
  const { start, adminDown } = await codefoxLoginState(sp);
  if (start) redirect(start);
  const errors = peopleAdminUrl() ? { ...ERRORS, account_disabled: "That account can't sign in here. Ask an Owner to check it in Foxden Admin." } : ERRORS;
  const withNext = (href: string) => (next ? `${href}?next=${encodeURIComponent(next)}` : href);
  // Under Codefox, Admin is the one federated door: the direct doors and the staff email link go dark.
  const sso = [
    ...(doors.codefox ? [{ href: withNext("/api/auth/codefox/start"), label: "Continue with Codefox" }] : []),
    ...(doors.google && googleOidcConfig() ? [{ href: "/api/auth/google/start", label: "Continue with Google" }] : []),
    ...providers.filter((p) => providerDoorOpen(p.kind, doors)).map((p) => ({ href: `/api/auth/oidc/${p.key}/start`, label: `Continue with ${p.label}` })),
  ];
  return (
    <AuthScreen title={`Sign in to ${PRODUCT_NAME}`} sso={sso}
      noAccess={noAccessEntry(sp.error, adminHome({ CODEFOX_AUTH_ISSUER: env().CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: env().CODEFOX_AUTH_ORIGIN }), "sechura")}
      notice={sp.signed_out ? "You’ve signed out." : !setUp && setupComesFirst(firstBoot()) ? FIRST_BOOT[firstBoot().by] : emailLink && sp.sent ? SENT : null}
      error={adminDown ? "Foxden Admin is unavailable. Try again later or use a recovery password." : sp.error ? errors[sp.error] ?? ERRORS.failed! : null}>
      {doors.magicLink && !emailLink && <p className="fx-screen-body">{sp.sent ? MAIL_OFF_COPY : "No mail service is set up, so sign-in links are off."}</p>}
      {emailLink && (
        <form method="post" action="/api/auth/magic/request">
          {next && <input type="hidden" name="next" value={next} />}
          <ScreenField label="Email address" name="email" type="email" autoComplete="email" />
          <ScreenSubmit pendingLabel="Sending…">Email me a sign-in link</ScreenSubmit>
        </form>
      )}
      <details className="fx-screen-foot wl-auth-details" open={adminDown || sp.local === "1" || sp.error === "password"}>
        <summary>Sign in with a recovery password</summary>
        <form method="post" action="/api/auth/password">
          {next && <input type="hidden" name="next" value={next} />}
          <ScreenField label="Email address" name="email" type="email" autoComplete="username" />
          <ScreenField label="Password" name="password" type="password" autoComplete="current-password" />
          <ScreenSubmit pendingLabel="Signing in…">Sign in with password</ScreenSubmit>
        </form>
      </details>
    </AuthScreen>
  );
}
