import { signInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { entraCredentials } from "@codefox/shared/env/predicates.ts";
import { BASE_PATH, withBasePath, withoutBasePath } from "@codefox/shared/http/base-path.ts";
import { playgroundOn } from "./playground";
import { RP_ID } from "./secret/vault";

/**
 * Whether something other than this app guards the front door. `selfhost`: the installer puts nginx Basic-Auth
 * in front, so the app may run with no sign-in. `managed`: nothing is in front, so a missing sign-in config
 * must fail closed. Kept free of dependencies and `server-only`: `auth.config.ts` runs on the Edge runtime.
 */

export type DeploymentMode = "managed" | "selfhost";

/**
 * `ARCTIC_DEPLOYMENT` wins; unset, `CODEFOX_AUTH_ORIGIN` decides, as older boxes expect. The default is
 * `selfhost`: the other way would lock every existing self-host install out.
 */
export function deploymentMode(env: Record<string, string | undefined> = process.env): DeploymentMode {
  const explicit = env.ARCTIC_DEPLOYMENT?.trim().toLowerCase();
  if (explicit === "managed" || explicit === "selfhost") return explicit;
  return env.CODEFOX_AUTH_ORIGIN ? "managed" : "selfhost";
}

/** Per provider, because the sign-in page must draw exactly the buttons `auth.config.ts` registers. */
function googleConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.AUTH_GOOGLE_ID);
}

/**
 * Null while it is off. `ENTRA_CLIENT_*`, else `AUTH_MICROSOFT_*`; `canonicalSuiteFacts` maps the same names,
 * but is not edge-safe. A tenant in `allowedTenants` admits its members outright. `pinnedTenant` only fixes
 * which directory is asked: it admits nobody by itself. `AUTH_MICROSOFT_SIGNIN=off` (exactly that) keeps the
 * door shut while the pair serves the calendar.
 */
export function entraSignIn(env: Record<string, string | undefined> = process.env): {
  clientId: string;
  clientSecret: string;
  allowedTenants: string[];
  pinnedTenant: string | null;
} | null {
  if (env.AUTH_MICROSOFT_SIGNIN?.trim().toLowerCase() === "off") return null;
  const creds = entraCredentials({
    ENTRA_CLIENT_ID: env.ENTRA_CLIENT_ID?.trim() || env.AUTH_MICROSOFT_ID?.trim(),
    ENTRA_CLIENT_SECRET: env.ENTRA_CLIENT_SECRET?.trim() || env.AUTH_MICROSOFT_SECRET?.trim(),
    ENTRA_ALLOWED_TENANTS: env.ENTRA_ALLOWED_TENANTS,
  });
  if (!creds) return null;
  const tenant = (env.MICROSOFT_TENANT || env.AUTH_MICROSOFT_TENANT || "").trim().toLowerCase();
  const pinnedTenant = tenant && !["organizations", "common", "consumers"].includes(tenant) ? tenant : null;
  return { ...creds, pinnedTenant };
}

export function entraConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return entraSignIn(env) !== null;
}

export function oidcConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.AUTH_OIDC_ID) || legacyAuth0Configured(env);
}

/** Only the literal `on`. The page still draws itself after a refusal or a sign-out, and for the password door. */
export function oidcAutoStart(env: Record<string, string | undefined> = process.env): boolean {
  return env.AUTH_OIDC_AUTO_START?.trim().toLowerCase() === "on" && oidcConfigured(env);
}

/**
 * A box with only the retired `AUTH_AUTH0_*` keys still signs in through that client. `AUTH_OIDC_ID` wins when
 * both are set. The provider id stays `auth0`, because it is in the callback the client has registered.
 */
export function legacyAuth0Configured(env: Record<string, string | undefined> = process.env): boolean {
  return !env.AUTH_OIDC_ID?.trim() && Boolean(env.AUTH_AUTH0_ID?.trim());
}

export function oidcProviderId(env: Record<string, string | undefined> = process.env): "oidc" | "auth0" {
  return legacyAuth0Configured(env) ? "auth0" : "oidc";
}

/**
 * Not an Auth.js provider, but it counts as "SSO is configured": otherwise `getSessionCtx` would hand every
 * visitor the system admin.
 */
export function codefoxConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.CODEFOX_AUTH_ISSUER?.trim());
}

/** Without a trailing slash; null when this box does not sign in through Codefox Auth. */
export function codefoxIssuer(env: Record<string, string | undefined> = process.env): string | null {
  return codefoxConfigured(env) ? env.CODEFOX_AUTH_ISSUER!.trim().replace(/\/+$/, "") : null;
}

export function ssoConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return googleConfigured(env) || entraConfigured(env) || oidcConfigured(env) || codefoxConfigured(env);
}

/** Anything but `on` or `off` is automatic. */
export type PasswordSignInSetting = "on" | "off" | "auto";

export function passwordSignInSetting(env: Record<string, string | undefined> = process.env): PasswordSignInSetting {
  const v = env.ARCTIC_PASSWORD_SIGNIN?.trim().toLowerCase();
  return v === "on" || v === "off" ? v : "auto";
}

/**
 * Order matters. `off` is never. Without a database and an `AUTH_SECRET` it is off whatever the switch says.
 * `RECALL_AUTH_IMPL=shared` registers no password provider, so off. `on` is on beside any SSO. Automatic is on
 * only when no SSO is configured; Microsoft does not count there, because its pair may be set for the calendar
 * alone.
 * Reads only env: the proxy uses this.
 */
export function passwordConfigured(env: Record<string, string | undefined> = process.env): boolean {
  const setting = passwordSignInSetting(env);
  if (setting === "off") return false;
  if (playgroundOn(env)) return false;
  if (!(env.AUTH_SECRET || env.NEXTAUTH_SECRET) || !env.DATABASE_URL?.trim()) return false;
  if (env.RECALL_AUTH_IMPL === "shared") return false;
  return setting === "on" || !(googleConfigured(env) || oidcConfigured(env) || codefoxConfigured(env));
}

/**
 * SSO or a password: every request then needs a session. The gate in `auth.config.ts` asks this, not
 * `ssoConfigured`.
 */
export function signInConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return ssoConfigured(env) || passwordConfigured(env);
}

/**
 * One answer for the buttons drawn and the providers registered. With `CODEFOX_AUTH_ISSUER` set, Google,
 * Microsoft and OIDC are neither: hiding a button is not access control. `AUTH_LEGACY_PROVIDERS=keep` (exactly
 * that, so a typo cannot reopen a provider) keeps them for a staged move. The password door is
 * `passwordConfigured`'s alone.
 */
export function signInPolicy(env: Record<string, string | undefined> = process.env): {
  google: boolean;
  entra: boolean;
  oidc: boolean;
  codefox: boolean;
  password: boolean;
} {
  // The playground: Codefox and nothing else, whatever else the box has set.
  if (playgroundOn(env)) {
    return { google: false, entra: false, oidc: false, codefox: codefoxConfigured(env), password: false };
  }
  const methods = signInMethods({
    codefox: codefoxConfigured(env),
    google: googleConfigured(env),
    entra: entraConfigured(env),
    otherDirect: oidcConfigured(env),
    password: passwordConfigured(env),
    keepDirectProviders: env.AUTH_LEGACY_PROVIDERS?.trim().toLowerCase() === "keep",
  });
  return {
    google: methods.google,
    entra: methods.entra,
    oidc: methods.otherDirect,
    codefox: methods.codefox,
    password: methods.password,
  };
}

/**
 * `open`: anyone the provider vouches for is provisioned on first sign-in. `members`: only an existing
 * account, a live invitation (any domain) or an `ADMIN_EMAILS` address. Any other non-empty value reads as
 * `members`: a typo must close the door. Foxden Cloud relies on `members`, because its issuer confirms who
 * someone is, not whether this workspace wants them.
 */
export type AdmissionMode = "open" | "members";

export function admissionMode(env: Record<string, string | undefined> = process.env): AdmissionMode {
  const value = env.ARCTIC_ADMISSION?.trim().toLowerCase() ?? "";
  return value === "" || value === "open" ? "open" : "members";
}

/** Null when it can. Advice only, never a gate: each case still fails closed. */
export function admissionIssue(env: Record<string, string | undefined> = process.env): string | null {
  const value = env.ARCTIC_ADMISSION?.trim().toLowerCase() ?? "";
  if (value !== "" && value !== "open" && value !== "members") {
    return `is \`${env.ARCTIC_ADMISSION}\`, which is neither \`members\` nor \`open\`; treating it as \`members\` (invite only).`;
  }
  if (admissionMode(env) !== "members") return null;
  if (!env.DATABASE_URL) {
    return "is `members` but DATABASE_URL is unset, so there are no accounts or invitations to admit; only ADMIN_EMAILS can sign in.";
  }
  if (env.MEMBERSHIP_ADMIN_URL?.trim()) {
    return "is `members` but MEMBERSHIP_ADMIN_URL hands membership to an external directory, which refuses invitations here; nobody new can join.";
  }
  if (env.RECALL_AUTH_IMPL === "shared") {
    return "is `members`, so RECALL_AUTH_IMPL=shared is ignored: the shared sign-in skips the invitation check, and every door must pass it.";
  }
  return null;
}

/**
 * Blank: the box itself. Set, the fields in `LOCKABLE_AUTH_KEYS` are read from the environment only and
 * refused in the app and over MCP, so an admin cannot quietly undo what the manager wrote.
 */
export function signInManagedBy(env: Record<string, string | undefined> = process.env): string {
  return env.ARCTIC_SIGN_IN_MANAGED_BY?.trim() ?? "";
}

/**
 * No trailing slash; "" when nothing names it. `APP_URL` wins over `PUBLIC_BASE_URL`, which is where the bot
 * calls back and can be an internal container address. Lives here to avoid a module cycle.
 */
export function appBase(env: Record<string, string | undefined> = process.env): string {
  // The one reading of the public origin. `AUTH_URL` is its older name.
  const url = [env.APP_URL, env.AUTH_URL, env.PUBLIC_BASE_URL].map((v) => v?.trim()).find(Boolean);
  return url ? url.replace(/\/+$/, "") : "";
}

/**
 * `PASSKEY_RP_ID`: the one hostname encrypted meetings' passkeys are made for, so they keep opening the vault after
 * Arctic moves to another address. A hosted Foxden sets it to its shared address (`meet.<slug>.foxden.codefox.ai`),
 * which keeps answering after a move and serves `/.well-known/webauthn` naming the new one (WebAuthn Related Origin
 * Requests). Null when unset or not a bare hostname: passkeys then use the page's own address, as before.
 */
export function passkeyRpId(env: Record<string, string | undefined> = process.env): string | null {
  const value = env.PASSKEY_RP_ID?.trim().toLowerCase();
  return value && RP_ID.test(value) ? value : null;
}

/** This request's origin when neither is set, with the base path, as `APP_URL` has it. */
export function appBaseOr(requestUrl: string, env: Record<string, string | undefined> = process.env): string {
  return appBase(env) || `${new URL(requestUrl).origin}${BASE_PATH}`;
}

/** Under a base path `new URL("/signin", "https://h/meet")` would drop /meet, so the path is prefixed, once. */
export function appUrl(path: string, requestUrl: string, env: Record<string, string | undefined> = process.env): URL {
  const base = appBaseOr(requestUrl, env);
  return BASE_PATH ? new URL(withBasePath(withoutBasePath(path)), new URL(base).origin) : new URL(path, base);
}

/**
 * The addresses docker-compose.yml uses; an explicit value wins. Production only: elsewhere an unset bot URL
 * means demo mode. Not the database, whose URL carries a password.
 */
export const STACK_DEFAULTS = {
  PUBLIC_BASE_URL: "http://app:3000",
  BOT_SERVICE_URL: "http://bot-service:8787",
  BOT_SERVICE_URLS:
    "http://bot-service:8787,http://bot-service-2:8787,http://bot-service-3:8787,http://bot-service-4:8787",
  ARCTIC_UPDATER_URL: "http://updater:9010/cgi-bin",
} as const;

export function stackValue(
  key: keyof typeof STACK_DEFAULTS,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const explicit = env[key]?.trim();
  if (explicit) return explicit;
  // `next build` runs as production too, on a machine with no /app/data.
  const running = env.NODE_ENV === "production" && env.NEXT_PHASE !== "phase-production-build";
  return running ? STACK_DEFAULTS[key] : undefined;
}

/**
 * Signs calls to the fleet, verifies its callbacks and gates `/api/bot-config`. Blank reads as unset, so
 * callers fail closed. Never trimmed: bot-service signs with the raw value.
 */
export function botServiceSecret(env: Record<string, string | undefined> = process.env): string | undefined {
  return env.BOT_SERVICE_SECRET || undefined;
}

/**
 * For links that leave the app. With none set, production throws, because a localhost redirect or link is
 * quietly broken for everyone; elsewhere it is `null` and the caller picks its fallback.
 */
export function publicAppUrl(env: Record<string, string | undefined> = process.env): string | null {
  const url = appBase(env);
  if (url) return url;
  if (env.NODE_ENV === "production") {
    throw new Error("APP_URL is not set: refusing to build a public link to localhost.");
  }
  return null;
}
