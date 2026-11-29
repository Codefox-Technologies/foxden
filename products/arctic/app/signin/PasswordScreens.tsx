import type { ReactNode } from "react";
import { SignInScreen, type SsoEntry } from "@brand/react/SignInScreen";
import { ArcticLockup, Byline } from "@/components/Logo";
import { brand } from "@/lib/brand";
import { MIN_PASSWORD_LENGTH } from "@/lib/password";
import { withBasePath } from "@codefox/shared/http/base-path";

/**
 * The built-in password door's screens: sign in, first-run admin, accept an
 * invitation, use a reset link, and the dead-link card. Every one of them is the
 * suite's own `SignInScreen`: sign-in through its built-in form, the three
 * new-password screens through its `children` slot (the card, brand block,
 * title, intro, alert and foot stay the library's), and the dead link with no
 * form at all. All server-rendered plain form posts: they work with no
 * JavaScript, and every control carries the chassis focus recipe.
 */

export const PASSWORD_ERRORS: Record<string, string> = {
  CredentialsSignin: "That email and password don't match an account here.",
  locked: "Too many attempts for this account. Wait 15 minutes, then try again.",
  rate_limited: "Too many attempts from this network. Wait a few minutes, then try again.",
  AccessDenied: "That account isn't approved yet.",
  mismatch: "The two passwords don't match.",
  policy: `Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`,
  domain: "That email domain cannot sign in to this workspace.",
  closed: "The manager account already exists. Sign in with it, or ask its owner for an invitation.",
  setup_token: "That setup link isn't right. Open the exact link the installer printed.",
  exists: "An account with this email already exists. Sign in instead.",
  invalid_link: "This link is no longer valid.",
  no_database: "Password sign-in needs a database. Ask someone who can manage Arctic.",
  Configuration: "Sign-in isn't configured yet. Ask someone who can manage Arctic.",
  CodefoxAuth: "Central sign-in didn't complete. Please try again.",
};

export function passwordError(code: string | undefined): string | null {
  if (!code) return null;
  return PASSWORD_ERRORS[code] ?? "Sign-in failed. Please try again.";
}

/** The house link: underlined at rest, the Button's focus ring (never faded). */
const LINK =
  "rounded-sm text-accent-ink underline decoration-accent-ink/40 underline-offset-2 outline-none hover:decoration-accent-ink focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background";

export function ScreenLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={withBasePath(href)} className={LINK}>
      {children}
    </a>
  );
}

function Brand() {
  return (
    <>
      <ArcticLockup height={36} />
      <Byline />
    </>
  );
}

/** The everyday screen: email and password, with an SSO entry when one is on too. */
export function PasswordSignIn({
  error,
  notice,
  next,
  sso,
}: {
  error: string | null;
  notice: string | null;
  next: string;
  sso: SsoEntry | readonly SsoEntry[] | null;
}) {
  return (
    <SignInScreen
      brand={<Brand />}
      title={`Sign in to ${brand().name}`}
      notice={notice}
      error={error}
      sso={sso}
      form={{ action: withBasePath("/api/auth/password/signin"), next: next === "/" ? undefined : next }}
      footer="Forgot your password? Ask a manager for a reset link."
    />
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="fx-label fx-screen-field">
      {label}
      {children}
    </label>
  );
}

function NewPasswordFields({ autoFocus = false }: { autoFocus?: boolean }) {
  return (
    <>
      <Field label="Password">
        <input
          className="fx-input fx-input-touch"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          maxLength={256}
          required
          autoFocus={autoFocus}
        />
      </Field>
      <Field label="Confirm password">
        <input
          className="fx-input fx-input-touch"
          name="confirm"
          type="password"
          autoComplete="new-password"
          minLength={MIN_PASSWORD_LENGTH}
          maxLength={256}
          required
        />
      </Field>
    </>
  );
}

function NameField({ defaultValue }: { defaultValue?: string }) {
  return (
    <Field label="Your name">
      <input
        className="fx-input fx-input-touch"
        name="name"
        type="text"
        autoComplete="name"
        maxLength={120}
        defaultValue={defaultValue}
      />
    </Field>
  );
}

/**
 * Den gate G7: a refusal takes the focus where it went wrong. These are
 * plain posts that come back as a fresh page, so the focus is the field's
 * `autofocus`, which needs no script: the address for a refusal about the
 * address, otherwise the password, which a refusal always clears.
 */
const EMAIL_REFUSALS = new Set(["domain", "exists", "closed"]);

function Submit({ children }: { children: ReactNode }) {
  return (
    <button type="submit" className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit">
      {children}
    </button>
  );
}

/** First run: nobody has an account yet, so the first one is the admin. */
export function SetupScreen({ error, errorCode, email, name, token }: {
  error: string | null;
  /** The `?error=` code, which says which field the focus goes back to. */
  errorCode?: string;
  /** What the refused form typed, handed back (lib/password-routes.ts `refuse`). */
  email?: string;
  name?: string;
  /** The setup link's token, handed back with the form (`ARCTIC_SETUP_TOKEN`); absent on a dev box that has none. */
  token?: string;
}) {
  const onEmail = !!error && EMAIL_REFUSALS.has(errorCode ?? "");
  return (
    <SignInScreen
      brand={<Brand />}
      title="Create the manager account"
      intro={`Nobody has an account on this ${brand().name} yet. The account you create now is its manager; everyone else joins by invitation. Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`}
      error={error}
    >
      <form method="post" action={withBasePath("/api/auth/password/setup")}>
        {token ? <input type="hidden" name="token" value={token} /> : null}
        <Field label="Email">
          <input
            className="fx-input fx-input-touch"
            name="email"
            type="email"
            autoComplete="email"
            required
            defaultValue={email}
            autoFocus={onEmail}
          />
        </Field>
        <NameField defaultValue={name} />
        <NewPasswordFields autoFocus={!!error && !onEmail} />
        <Submit>Create manager account</Submit>
      </form>
    </SignInScreen>
  );
}

/**
 * First run without the setup link. The box has no account yet, but the form to make one opens only with the token
 * the installer printed, so a stranger who finds the address first gets this and nothing to submit. With no token
 * configured at all (production) it names the fix instead.
 */
export function SetupClosedScreen({ missing, wrong }: { missing: boolean; wrong: boolean }) {
  return (
    <SignInScreen
      brand={<Brand />}
      title="Setup needs its link"
      intro={
        missing
          ? `This ${brand().name} has no setup token, so nobody can create its manager account yet. Whoever runs the server sets ARCTIC_SETUP_TOKEN in the .env (openssl rand -hex 32), recreates the app (docker compose up -d), then opens /signin?setup=<that value>.`
          : `The manager account is not created yet. Open the setup link the installer printed at the end of the install: /signin?setup=<token>. It is also ARCTIC_SETUP_TOKEN in the server's .env.`
      }
      error={wrong ? passwordError("setup_token") : null}
    />
  );
}

/** An invitation link: the address is fixed, the invitee picks a password. */
export function InviteScreen({ token, email, error, name, ssoHref }: {
  token: string;
  email: string;
  error: string | null;
  /** The name the refused form typed, handed back. */
  name?: string;
  ssoHref: string | null;
}) {
  return (
    <SignInScreen
      brand={<Brand />}
      title={`Join ${brand().name}`}
      intro={`You were invited as ${email}. Choose a password of at least ${MIN_PASSWORD_LENGTH} characters to activate your account.`}
      error={error}
      footer={ssoHref ? <ScreenLink href={ssoHref}>Sign in with single sign-on instead</ScreenLink> : undefined}
    >
      <form method="post" action={withBasePath("/api/auth/password/invite")}>
        <input type="hidden" name="token" value={token} />
        <input type="hidden" name="email" value={email} autoComplete="username" />
        <NameField defaultValue={name} />
        <NewPasswordFields autoFocus={!!error} />
        <Submit>Set password and sign in</Submit>
      </form>
    </SignInScreen>
  );
}

/** An admin's one-time reset link. */
export function ResetScreen({ token, email, error }: { token: string; email: string; error: string | null }) {
  return (
    <SignInScreen
      brand={<Brand />}
      title="Choose a new password"
      intro={`For ${email}. At least ${MIN_PASSWORD_LENGTH} characters. This link works once.`}
      error={error}
    >
      <form method="post" action={withBasePath("/api/auth/password/reset")}>
        <input type="hidden" name="token" value={token} />
        <input type="hidden" name="email" value={email} autoComplete="username" />
        <NewPasswordFields autoFocus={!!error} />
        <Submit>Set new password</Submit>
      </form>
    </SignInScreen>
  );
}

/**
 * Unknown, expired, used and revoked links all land here, in the same words,
 * so nothing tells a prober which of them they hit.
 */
export function DeadLinkScreen({ kind }: { kind: "invite" | "reset" }) {
  return (
    <SignInScreen
      brand={<Brand />}
      title="This link is no longer valid"
      intro={
        kind === "invite"
          ? "Invitation links work once and stop working after a while. Ask whoever invited you to send a new one."
          : "Reset links work once and stop working after 24 hours. Ask a manager for a new one."
      }
      footer={<ScreenLink href="/signin">Go to sign in</ScreenLink>}
    />
  );
}
