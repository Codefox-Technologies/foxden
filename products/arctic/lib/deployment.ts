import { signInMethods } from "@codefox/shared/auth/sign-in-methods.ts";
import { entraCredentials } from "@codefox/shared/env/predicates.ts";
import { BASE_PATH, withBasePath, withoutBasePath } from "@codefox/shared/http/base-path.ts";
import { playgroundOn } from "./playground";

/**
 * What KIND of deployment this process is — the access-policy question, split
 * out from the Codefox-coupling question it used to ride on.
 *
 * `auth.config.ts` needs to know one thing before it can gate a request: is
 * something OTHER than this app guarding the front door? Two shapes exist:
 *
 *  - **selfhost** — an operator's own box, stood up by `scripts/install.sh`,
 *    which seeds an nginx Basic-Auth htpasswd. The app may legitimately run
 *    with no SSO configured, because the operator's own gate is in front of it.
 *  - **managed** — a box we or a client operate as a real product surface
 *    (meet.codefox.ai carries exactly one `auth_basic` directive and it is
 *    `off`). Here a missing SSO config is not "unconfigured", it is BROKEN:
 *    without a session check every meeting recording is public. Fail closed.
 *
 * That question used to be answered by `CODEFOX_AUTH_ORIGIN` — the origin of
 * the Codefox admin console. It was a fair proxy while Codefox ran the only
 * managed box, because reaching the console is what a fleet deployment does.
 * It stops being fair the moment a managed deployment exists that has no
 * Codefox coupling at all: a client box sets no console origin, would be read
 * as self-host, and would publish everything. One var was answering three
 * questions (gateway URL, access-feed origin, deployment kind); this module
 * takes the third one back.
 *
 * Dependency-free and NOT `server-only` on purpose: `auth.config.ts` runs on
 * the Edge runtime in middleware, so anything it imports must too.
 */

export type DeploymentMode = "managed" | "selfhost";

/**
 * Resolve the deployment kind.
 *
 * `ARCTIC_DEPLOYMENT` is the explicit answer and always wins. When it is unset
 * we fall back to the old `CODEFOX_AUTH_ORIGIN` signal, which keeps every box
 * that predates this module — Codefox's fleet and every self-host install —
 * behaving exactly as it did before, with no env change on either.
 *
 * The default is `selfhost` rather than `managed` because the installer path is
 * the common one and it ships its own gate; defaulting the other way would fail
 * every existing self-host install closed on the next image pull. A NEW managed
 * deployment is expected to say so, and `collectConfigIssues` refuses to let one
 * run without SSO.
 */
export function deploymentMode(env: Record<string, string | undefined> = process.env): DeploymentMode {
  const explicit = env.ARCTIC_DEPLOYMENT?.trim().toLowerCase();
  if (explicit === "managed" || explicit === "selfhost") return explicit;
  return env.CODEFOX_AUTH_ORIGIN ? "managed" : "selfhost";
}

/**
 * Which SSO providers this build can offer, as configured by env.
 *
 * Split per provider because the sign-in page has to render exactly the
 * buttons `auth.config.ts` registers: a box wired to a platform's OIDC provider
 * and nothing else must not offer a Google button that can only fail, and the
 * copy next to it must not name Google either.
 */
export function googleConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.AUTH_GOOGLE_ID);
}

/**
 * The Microsoft door's registration, or null while it is off. The client pair
 * turns it on, as Google's does: the suite's `ENTRA_CLIENT_*`, else the
 * `AUTH_MICROSOFT_*` this box's calendar connection has always read (the
 * spellings `canonicalSuiteFacts` maps, read here by hand because this module
 * must stay Edge-safe and `env/suite` is not).
 *
 * `allowedTenants` is `ENTRA_ALLOWED_TENANTS`: a tenant listed there admits its
 * members outright, as a domain on `ALLOWED_EMAIL_DOMAINS` does. `pinnedTenant`
 * is `AUTH_MICROSOFT_TENANT` when it names a real directory (not
 * `organizations` or `common`): it fixes the authority, so Microsoft asks only
 * that directory and the token's tenant is checked against it, but it admits
 * nobody by itself; a person still meets the Google rule. With both blank any
 * work or school account may try, and meets the Google rule.
 *
 * `AUTH_MICROSOFT_SIGNIN=off` keeps the door shut while the client pair stays
 * set for the calendar connection: a box whose people sign in through its own
 * identity provider (a company's own Meet, through its own identity service) must not offer Microsoft
 * beside it. Exactly the literal `off`; anything else leaves the pair in charge.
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

/**
 * `AUTH_OIDC_AUTO_START=on`: the sign-in page starts the single sign-on door by
 * itself instead of waiting for its button, so a person already signed in to
 * the identity provider (a company's people, already signed in to its own) lands in
 * Meet with no click. Exactly the literal `on`; anything else keeps the page.
 * The page still draws itself for a refusal, a sign-out just done, the
 * password door and the links a person must read (`app/signin/page.tsx`).
 */
export function oidcAutoStart(env: Record<string, string | undefined> = process.env): boolean {
  return env.AUTH_OIDC_AUTO_START?.trim().toLowerCase() === "on" && oidcConfigured(env);
}

/**
 * A box whose `.env` still carries the retired `AUTH_AUTH0_*` keys and no
 * `AUTH_OIDC_ID` keeps signing in through its Auth0 client, exactly as it did
 * before the OIDC door. The Acme meet box was rolled to the OIDC
 * image with its `.env` unchanged and every sign-in was refused; this keeps
 * that box working until its `.env` moves to `AUTH_OIDC_*`. `AUTH_OIDC_ID`
 * wins when both are set. The Auth.js provider id (and so the callback the
 * Auth0 client has registered) stays `auth0` on this path.
 */
export function legacyAuth0Configured(env: Record<string, string | undefined> = process.env): boolean {
  return !env.AUTH_OIDC_ID?.trim() && Boolean(env.AUTH_AUTH0_ID?.trim());
}

/** The Auth.js provider id the single sign-on button must sign in with. */
export function oidcProviderId(env: Record<string, string | undefined> = process.env): "oidc" | "auth0" {
  return legacyAuth0Configured(env) ? "auth0" : "oidc";
}

/**
 * Central sign-in through Codefox Auth (`lib/codefox-sso.ts`). Not an Auth.js
 * provider: the flow is the suite's own PKCE leg and lands in an Auth.js
 * session at the end, so it has no entry in `auth.config.ts`'s provider list
 * and no `/api/auth/signin/<id>` route — only the button and the two routes
 * under `/api/auth/codefox/`. It still counts as "SSO is configured": a box
 * that can only be entered through Codefox Auth must demand a session exactly
 * as a Google-only box does, or `getSessionCtx` would hand every visitor the
 * system admin.
 */
export function codefoxConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.CODEFOX_AUTH_ISSUER?.trim());
}

/** The central issuer, trimmed and without a trailing slash, or null when this box does not sign in through Codefox Auth. */
export function codefoxIssuer(env: Record<string, string | undefined> = process.env): string | null {
  return codefoxConfigured(env) ? env.CODEFOX_AUTH_ISSUER!.trim().replace(/\/+$/, "") : null;
}

export function ssoConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return googleConfigured(env) || entraConfigured(env) || oidcConfigured(env) || codefoxConfigured(env);
}

/** `ARCTIC_PASSWORD_SIGNIN`: `on`, `off`, or anything else (blank) for automatic. */
export type PasswordSignInSetting = "on" | "off" | "auto";

export function passwordSignInSetting(env: Record<string, string | undefined> = process.env): PasswordSignInSetting {
  const v = env.ARCTIC_PASSWORD_SIGNIN?.trim().toLowerCase();
  return v === "on" || v === "off" ? v : "auto";
}

/**
 * Built-in email + password sign-in (`lib/password-accounts.ts`), the way in
 * for a self-hosted box with no identity provider at all.
 *
 * Precedence, in order:
 *
 *  1. `ARCTIC_PASSWORD_SIGNIN=off` — never.
 *  2. It needs a database (the hashes live there) and a real `AUTH_SECRET`
 *     (it signs the session). Without both it is off whatever the switch
 *     says, so `pnpm dev`, the demo and the in-memory store are unchanged;
 *     `collectConfigIssues` names the gap when the switch says `on`.
 *  3. `RECALL_AUTH_IMPL=shared` — off: the shared factory registers no
 *     Credentials provider, and a door with nothing behind it is worse than
 *     none.
 *  4. `ARCTIC_PASSWORD_SIGNIN=on` — on, beside whatever SSO is configured,
 *     including Codefox Auth (`signInMethods` keeps the password door as the
 *     suite's break-glass one).
 *  5. Otherwise (automatic) — on exactly when no SSO provider is configured,
 *     so a box that signs in with Google, an OIDC provider or Codefox Auth today draws
 *     the same screen after an upgrade. Microsoft does not count here: its
 *     pair was a calendar connection only until it became a sign-in door, so
 *     a box that set it for the calendar and signs in with passwords keeps
 *     its password door, with the Microsoft button beside it.
 *
 * Env-only and dependency-free, like everything here: middleware reads it.
 */
export function passwordConfigured(env: Record<string, string | undefined> = process.env): boolean {
  const setting = passwordSignInSetting(env);
  if (setting === "off") return false;
  // The playground signs in through Codefox only (lib/playground.ts); its boot
  // refuses an explicit `on`, and automatic is off here too.
  if (playgroundOn(env)) return false;
  if (!(env.AUTH_SECRET || env.NEXTAUTH_SECRET) || !env.DATABASE_URL?.trim()) return false;
  if (env.RECALL_AUTH_IMPL === "shared") return false;
  return setting === "on" || !(googleConfigured(env) || oidcConfigured(env) || codefoxConfigured(env));
}

/**
 * Some per-person sign-in exists — SSO or a password — so every request needs
 * a session. This, not `ssoConfigured`, is what the gate in `auth.config.ts`,
 * `authConfigured()` and the managed-box boot check ask.
 */
export function signInConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return ssoConfigured(env) || passwordConfigured(env);
}

/**
 * Which buttons the sign-in screen draws AND which providers `auth.config.ts`
 * registers — one answer, so a provider without a button and a button without
 * a provider are both impossible. The rule is the suite's (`signInMethods`),
 * with the OIDC door as Arctic's `otherDirect` door.
 *
 * **Codefox Auth takes precedence.** Once `CODEFOX_AUTH_ISSUER` is set, the
 * console's grant is the admission decision and Google, Microsoft and OIDC
 * are neither drawn nor registered: hiding a button is not access control, and
 * an unregistered provider has no `/api/auth/signin/<id>` to walk in through
 * (the Microsoft routes refuse while `entra` is false).
 * `AUTH_GOOGLE_ID` and `AUTH_MICROSOFT_ID` may stay set: each is also a
 * calendar connection's client, which this does not touch.
 *
 * `AUTH_LEGACY_PROVIDERS=keep` is the one exception, for a staged cutover:
 * Google/OIDC stay beside the Codefox button until every person on the box
 * holds a `recall` grant. It is also how Foxden Cloud draws a customer's own
 * Google door beside the Codefox one its owner signs in through; it
 * only writes `keep` together with `ARCTIC_ADMISSION=members`. Exactly the
 * literal `keep`; anything else is the default, so a typo cannot reopen a
 * provider.
 *
 * With no issuer, byte-identical to before this policy existed: a box that
 * never set `CODEFOX_AUTH_ISSUER` cannot tell it is there.
 *
 * The password door is not a federated one and Codefox does not dark it —
 * `passwordConfigured` decides it alone.
 */
export function signInPolicy(env: Record<string, string | undefined> = process.env): {
  google: boolean;
  entra: boolean;
  oidc: boolean;
  codefox: boolean;
  password: boolean;
} {
  // The playground (lib/playground.ts): Continue with Codefox and nothing
  // else, whatever else the box has set. Not drawn is not registered either,
  // since auth.config.ts reads this same answer.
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
 * Who may get an account on this box once an identity provider has vouched
 * for them: `ARCTIC_ADMISSION`.
 *
 *  - **open** (unset): anyone the provider vouches for is provisioned on first
 *    sign-in, as Arctic always has. The Google and OIDC legs still apply the
 *    domain allowlist first; the Codefox leg leaves the decision to the issuer.
 *  - **members**: only people this box already knows get in: an existing
 *    account, a live invitation (from any email domain), or an address in
 *    `ADMIN_EMAILS`. Foxden Cloud sets it on every instance it provisions,
 *    because Cloud's issuer confirms *who* someone is, not whether this
 *    workspace wants them. `lib/admission.ts` enforces it; `/api/health`
 *    reports it, and Cloud vouches for anyone but the owner only while it does.
 *
 * Any other non-empty value reads as `members`: a typo must close the door,
 * never open it. `admissionIssue` says so at boot.
 */
export type AdmissionMode = "open" | "members";

export function admissionMode(env: Record<string, string | undefined> = process.env): AdmissionMode {
  const value = env.ARCTIC_ADMISSION?.trim().toLowerCase() ?? "";
  return value === "" || value === "open" ? "open" : "members";
}

/**
 * Why `ARCTIC_ADMISSION` cannot do what it says on this box, or null. Advice
 * for `collectConfigIssues`, never a gate: each case still fails closed.
 */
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
 * Who sets this box's sign-in, when it is not the box itself:
 * `ARCTIC_SIGN_IN_MANAGED_BY`, e.g. `Foxden Cloud`. Blank means nobody, and
 * the Install panel's sign-in fields stay editable as before.
 *
 * Set, the fields that decide who gets in (`LOCKABLE_AUTH_KEYS` in
 * lib/app-config-core.ts) are read from the environment only and refused in
 * the app and over MCP, naming this value as the place to change them. Cloud
 * writes that environment over SSH; an admin in the app cannot quietly undo
 * it. `/api/health` reports whether it is set, which Cloud checks before and
 * after it changes a box's sign-in.
 */
export function signInManagedBy(env: Record<string, string | undefined> = process.env): string {
  return env.ARCTIC_SIGN_IN_MANAGED_BY?.trim() ?? "";
}

/**
 * The public origin of this install, with no trailing slash, or "" when the
 * operator has named neither variable.
 *
 * Lives here rather than beside its callers because there are now two of them —
 * `lib/mcp-tools.ts` builds meeting share links from it and `lib/mcp-members.ts`
 * builds invitation links — and the obvious alternative, importing it from one
 * into the other, is a module cycle: `mcp-tools` imports `mcp-members`'s toolset.
 *
 * `APP_URL` wins over `PUBLIC_BASE_URL` because they are not synonyms on a
 * self-hosted box: `PUBLIC_BASE_URL` is the URL the BOT calls back on, which
 * `.env.prod.example` sets to an internal container address, while `APP_URL` is
 * the name a person types. A link built from the callback URL reaches nobody.
 */
export function appBase(env: Record<string, string | undefined> = process.env): string {
  // The one reading of the public origin: `publicAppUrl`, `appBaseOr`, `appUrl` and every link and
  // origin check build on it. `AUTH_URL` is the legacy name compose has always set to `APP_URL`.
  const url = [env.APP_URL, env.AUTH_URL, env.PUBLIC_BASE_URL].map((v) => v?.trim()).find(Boolean);
  return url ? url.replace(/\/+$/, "") : "";
}

/**
 * `appBase()`, or this request's origin when neither variable is set. Under a
 * base path (NEXT_PUBLIC_BASE_PATH, the playground's /meet) the origin fallback
 * carries that path too, as `APP_URL` does there (https://playground.codefox.ai/meet).
 */
export function appBaseOr(requestUrl: string, env: Record<string, string | undefined> = process.env): string {
  return appBase(env) || `${new URL(requestUrl).origin}${BASE_PATH}`;
}

/**
 * An absolute URL for a path on this app, for a redirect. Without a base path it
 * is exactly `new URL(path, appBaseOr(requestUrl))`, as these routes always wrote
 * it. Under one, `new URL("/signin", "https://h/meet")` would drop /meet, so the
 * path is prefixed with the base path (once, whether or not it already carried
 * it) on the base's origin: Next serves this app at nothing else.
 */
export function appUrl(path: string, requestUrl: string, env: Record<string, string | undefined> = process.env): URL {
  const base = appBaseOr(requestUrl, env);
  return BASE_PATH ? new URL(withBasePath(withoutBasePath(path)), new URL(base).origin) : new URL(path, base);
}

/**
 * The in-network addresses `docker-compose.yml`'s app service has always set as
 * literals, so a production `.env` line for any of them never had an effect.
 * They are the image's defaults now; an explicit value still wins for this
 * release (issue #1009).
 *
 * Production only. Outside it an unset bot URL means demo mode — `pnpm dev`
 * and every test rely on it, and neither has a compose network to resolve
 * these names on. The database is not here: DATABASE_URL carries a password,
 * so compose always sets it, and unset means the in-memory store.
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
 * The secret shared with bot-service: it signs dispatch, stop and recording
 * calls to the fleet, verifies the fleet's callbacks, and gates
 * `/api/bot-config`. Blank reads as unset, so every caller fails closed on one
 * `if (!secret)`. Not trimmed: bot-service signs with the raw value, and a
 * trimmed copy here would refuse every callback from a box whose `.env` line
 * carries a trailing space.
 */
export function botServiceSecret(env: Record<string, string | undefined> = process.env): string | undefined {
  return env.BOT_SERVICE_SECRET || undefined;
}

/**
 * The public origin browsers and identity providers are sent to, for links
 * that leave the app: OAuth redirect URIs, CRM source links.
 *
 * `APP_URL` is the one name. `AUTH_URL` and `PUBLIC_BASE_URL` are read after it
 * for an `.env` that predates that (compose has always set `AUTH_URL` to
 * `APP_URL`, so production resolves identically). With none set, production
 * throws: a localhost redirect URI or link is broken for everyone who gets it,
 * and quietly so. Outside production it is `null` and the caller picks its dev
 * fallback.
 */
export function publicAppUrl(env: Record<string, string | undefined> = process.env): string | null {
  const url = appBase(env);
  if (url) return url;
  if (env.NODE_ENV === "production") {
    throw new Error("APP_URL is not set: refusing to build a public link to localhost.");
  }
  return null;
}
