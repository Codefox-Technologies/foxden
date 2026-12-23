/**
 * In words a person can read, for the sign-in screen. Which providers are on is `signInPolicy()`'s answer,
 * never read again here, or a line could name a provider with no button. No dependencies and not
 * `server-only`: edge code sits beside it.
 */
import { signInPolicy } from "./deployment";

export interface SsoIdentity {
  oidc: boolean;
  /**
   * The issuer's host, or `AUTH_SSO_LABEL`. Null when the OIDC door is off or its issuer is unreadable: name no
   * host rather than a wrong one.
   */
  oidcIssuerHost: string | null;
  google: boolean;
  entra?: boolean;
  codefox: boolean;
  /**
   * `SUPPORT_EMAIL` only, never taken from `ADMIN_EMAILS`: this shows on a page with no sign-in, and publishing
   * an admin's address is the operator's decision.
   */
  supportEmail: string | null;
}

/**
 * It goes into a `mailto:` link, so an allowlist: a `?` in either part would add headers and send a blind copy
 * to whoever the value named. Narrower than RFC 5322 on purpose.
 */
const LABEL = String.raw`[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?`;
const EMAIL_RE = new RegExp(`^[A-Za-z0-9._+-]+@${LABEL}(?:\\.${LABEL})+$`);

/** It is drawn in one short line on the sign-in page. */
const MAX_LABEL = 64;

function issuerHost(issuer: string | undefined): string | null {
  const raw = issuer?.trim();
  if (!raw) return null;
  try {
    // Issuers are written with and without the scheme.
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    return url.hostname || null;
  } catch {
    return null;
  }
}

export function ssoIdentity(
  // Guarded because a client component imports this file and may have no process object.
  env: Record<string, string | undefined> = typeof process === "undefined" ? {} : process.env,
): SsoIdentity {
  const read = (key: string) => {
    const value = env[key]?.trim();
    return value ? value : undefined;
  };
  // The policy, not `signInProviders`, whose zero-config Google this line must not name.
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
 * Null when there is nothing true to say: a zero-config box draws Google only because Auth.js needs a
 * provider.
 */
export function ssoProvenance(identity: SsoIdentity): string | null {
  const { oidc, oidcIssuerHost, google, entra, codefox } = identity;
  const accounts = [google ? "a Google account" : null, entra ? "a Microsoft account" : null].filter(Boolean);
  if (codefox) {
    // The console is the directory; anything drawn beside it is named so the person knows both ways work.
    const others = [oidc ? "single sign-on" : null, ...accounts].filter(Boolean);
    return others.length
      ? `Sign-in goes through your organization, or ${others.join(" or ")}`
      : "Sign-in goes through your organization";
  }
  if (!oidc) return null;
  const via = oidcIssuerHost ? `Single sign-on via ${oidcIssuerHost}` : "Single sign-on";
  return accounts.length ? `${via}, or ${accounts.join(" or ")}` : via;
}
