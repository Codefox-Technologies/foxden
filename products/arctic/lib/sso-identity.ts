/**
 * Who is vouching for the person at the sign-in screen, in words they can read.
 *
 * `deployment.ts` answers "is a provider configured" as a boolean, which is all
 * `auth.config.ts` needs to register one. A person standing in front of the
 * button needs more than that: WHICH directory is about to be asked, and who to
 * write to when it says no. A white-labelled install makes both worse — the
 * screen says "Acme meet", the button says "single sign-on", and nothing on it
 * connects either to the identity provider the org actually runs.
 *
 * That screen is also the middle of the MCP connect flow: Claude Code opens
 * /oauth/authorize, middleware bounces to /signin, and an unexplained button is
 * where a connect attempt stops.
 *
 * Dependency-free and NOT `server-only`, matching `deployment.ts`: this sits in
 * the neighbourhood Edge middleware imports, and the environment arrives as an
 * argument so it is testable without touching the process.
 *
 * Which providers are ON is asked of `signInPolicy()` in `deployment.ts` — the
 * source `signInProviders()` and `auth.config.ts` both read — rather than
 * re-read here: two spellings of "is the OIDC door configured" is how you get a button
 * with no line under it, or a line naming a provider that has no button.
 * `AUTH_OIDC_ID="   "` was exactly that — one side trimmed, the other did not.
 */
import { signInPolicy } from "./deployment";

export interface SsoIdentity {
  /** Whether an OIDC provider is what this box authenticates against. */
  oidc: boolean;
  /**
   * A label for that provider: its issuer host, or `AUTH_SSO_LABEL` when the
   * operator gave one. Null when the OIDC door is off, and ALSO when it is on but the
   * issuer is unreadable: the screen then says "single sign-on" without a
   * host, because naming no host is honest and naming a wrong one is not.
   */
  oidcIssuerHost: string | null;
  /** Whether the Google button is the other half of the line. */
  google: boolean;
  /** Whether the Microsoft button is drawn too. */
  entra?: boolean;
  /** Whether central sign-in through Codefox Auth is the way in. */
  codefox: boolean;
  /**
   * Address a locked-out person can write to. Opt-in via `SUPPORT_EMAIL` and
   * deliberately NOT derived from `ADMIN_EMAILS`: this renders on a page with
   * no session in front of it, and publishing an admin's address on the open
   * internet is the operator's decision to make, not a default to inherit.
   */
  supportEmail: string | null;
}

/**
 * Safe in `href={`mailto:${…}`}` — an ALLOWLIST, not a list of characters to
 * keep out. The blocklist this replaced looked strict and was not: it excluded
 * quotes, commas and angle brackets but still admitted `?`, `&`, `=` and `%`,
 * so `support@example.com?bcc=attacker%40evil.com` passed and every "Need
 * access?" click sent a blind copy — plus an attacker-chosen subject and body —
 * to whoever the value named. `?` in the LOCAL part does the same thing one
 * character earlier: everything before it becomes the address and the rest
 * becomes mailto headers.
 *
 * So: a local part of letters, digits and `. _ + -`, and domain labels that are
 * strictly letter-digit-hyphen (a `?` has no business in a hostname). That is
 * narrower than RFC 5322 and deliberately so — the cost of refusing an exotic
 * but valid address is one missing line on a screen that still works, and the
 * cost of accepting a crafted one is a sign-in page that mails somewhere else.
 */
const LABEL = String.raw`[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?`;
const EMAIL_RE = new RegExp(`^[A-Za-z0-9._+-]+@${LABEL}(?:\\.${LABEL})+$`);

/**
 * A label renders on an unauthenticated page in a 12px line. Long values are
 * the operator's own doing rather than an attack, but an uncapped one is still
 * a layout break shipped by env, so it is bounded here instead of by CSS.
 */
const MAX_LABEL = 64;

/** `https://id.acme.ai` to `id.acme.ai`. Null on anything unparseable. */
function issuerHost(issuer: string | undefined): string | null {
  const raw = issuer?.trim();
  if (!raw) return null;
  try {
    // Issuers are written both ways in the wild, with the scheme
    // (.env.prod.example asks for it) and without. Accept both rather than
    // showing nothing to an install that omitted `https://`.
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return url.hostname || null;
  } catch {
    return null;
  }
}

export function ssoIdentity(
  // Guarded like `brand.ts`: `app/signin/SignInForm.tsx` is a "use client"
  // module that imports from this file, so the default must not assume a
  // process object exists. Nothing calls it client-side today; the asymmetry
  // with its neighbour was unintentional rather than deliberate.
  env: Record<string, string | undefined> = typeof process === "undefined" ? {} : process.env,
): SsoIdentity {
  const read = (key: string) => {
    const value = env[key]?.trim();
    return value ? value : undefined;
  };
  // The policy, not `signInProviders`: that adds the zero-config fallback
  // (Google drawn so Auth.js has a provider), which this line must not name.
  const drawn = signInPolicy(env);
  const oidc = drawn.oidc;
  const label = read("AUTH_SSO_LABEL")?.slice(0, MAX_LABEL);
  const supportEmail = read("SUPPORT_EMAIL")?.toLowerCase();
  return {
    oidc,
    oidcIssuerHost: oidc ? (label ?? issuerHost(read("AUTH_OIDC_ISSUER") ?? read("AUTH_AUTH0_ISSUER"))) : null,
    google: drawn.google,
    entra: drawn.entra,
    codefox: drawn.codefox,
    supportEmail: supportEmail && EMAIL_RE.test(supportEmail) ? supportEmail : null,
  };
}

/**
 * The one sentence naming the directory in play, built here rather than in each
 * screen — /signin and /oauth/authorize are two steps of ONE flow, and two
 * hand-typed versions of this line is how they drift.
 *
 * Null when there is nothing true to say: a zero-config box registers Google so
 * Auth.js has a provider (see `signInProviders`), and announcing "Google" to a
 * demo install nobody signs into with Google would be noise dressed as fact.
 */
export function ssoProvenance(identity: SsoIdentity): string | null {
  const { oidc, oidcIssuerHost, google, entra, codefox } = identity;
  const accounts = [google ? "a Google account" : null, entra ? "a Microsoft account" : null].filter(Boolean);
  if (codefox) {
    // The console is the directory; anything else drawn beside it is the
    // cutover exception, named so the person knows both routes are real.
    const others = [oidc ? "single sign-on" : null, ...accounts].filter(Boolean);
    return others.length
      ? `Sign-in goes through your organization, or ${others.join(" or ")}`
      : "Sign-in goes through your organization";
  }
  if (!oidc) return null;
  const via = oidcIssuerHost ? `Single sign-on via ${oidcIssuerHost}` : "Single sign-on";
  return accounts.length ? `${via}, or ${accounts.join(" or ")}` : via;
}
