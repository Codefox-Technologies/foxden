import { describeAiState, type AiUse } from "@codefox/shared/ai/mode.ts";
import type { EntraConfig } from "@codefox/shared/auth/entra.ts";
import type { GoogleOidcConfig } from "@codefox/shared/auth/oidc.ts";
import { codefoxConfigFromEnv } from "@codefox/shared/auth/codefox-client.ts";
import {
  accessFeedShape,
  allowedEmailDomains as sharedAllowedEmailDomains,
  appSecretShape,
  bugIntakeDestination,
  bugIntakeShape,
  entraCredentials,
  entraOAuthShape,
  firstOwnerShape,
  googleOAuthShape,
  peopleManagedByShape,
  signInDomainsShape,
  emailBackendIssues,
  emailShape,
  stripBlanks,
  suiteEventsPrivateShape,
  withSuiteOrigins,
} from "@codefox/shared/env";
import { parsePrivateTargets } from "@codefox/shared/net/outbound.ts";
import { centralDirectory } from "@codefox/shared/access/directory.ts";
import { peopleFromAdminIssues } from "@codefox/shared/access/people-master.ts";
import { applyRetiredKeys } from "@codefox/shared/env/retired.ts";
import { orgIdForDomain } from "@codefox/shared/tenancy";
import { z } from "zod/v3";

/**
 * The AI Pampas calls: chat on `fast` (the respondent's grammar assist) and `best` (summaries, briefs, form drafts),
 * through Codefox Admin's gateway only (`@codefox/shared/ai/mode.ts`).
 */
export const PAMPAS_AI: AiUse = { service: "chat" };

/** Connected to Codefox Admin: its origin (or `admin.<CODEFOX_APEX>`) and Pampas' feed secret, the gateway's signer. */
export function adminConnected(e: { CODEFOX_AUTH_ORIGIN?: string; CODEFOX_AUTH_FEED_SECRET?: string }): boolean {
  return Boolean(e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET);
}

const schema = z
  .object({
    NODE_ENV: z.string().optional(),
    DATABASE_URL: z.string().url(),
    ...appSecretShape,
    BASE_URL: z.string().url(),
    FORMS_ORIGIN: z.string().url().optional(),
    ORG_NAME: z.string().min(1),
    ...emailShape,
    // The e2e backstage route (app/api/dev/api-key) opens only with this AND
    // EMAIL_BACKEND=none. EMAIL_BACKEND defaults to none on a real install, so
    // that alone must never open it; no production compose, manifest or .env
    // example sets this.
    E2E_BACKSTAGE: z.enum(["0", "1"]).optional(),
    // The password first boot (/setup) needs this as ?token= (Cape's rule,
    // lib/auth/bootstrap.ts setupTokenOk). Unset in production, it stays shut.
    PAMPAS_SETUP_TOKEN: z.string().min(16).optional(),
    /** Test seam: when set, the `none` backend appends each suppressed message to <dir>/mailbox.jsonl. */
    EMAIL_FILE_DIR: z.string().optional(),
    STORAGE_DIR: z.string().default("./data"),
    // The suite bug-report button. Unset → the rail draws no button at all;
    // Pulse's origin comes from PULSE_ORIGIN / CODEFOX_APEX rather than a
    // second variable naming the same host. See `@codefox/shared/env`.
    ...bugIntakeShape,
    /** Respondent session TTL in ms (sliding); unset → 24 h. */
    RESPONDENT_SESSION_TTL_MS: z.coerce.number().int().positive().optional(),
    CAPTCHA_PROVIDER: z.enum(["turnstile", "hcaptcha"]).optional(),
    CAPTCHA_SITE_KEY: z.string().optional(),
    CAPTCHA_SECRET: z.string().optional(),
    /*
     * AI, by the suite's one rule (@codefox/shared/ai/mode.ts). Connected to
     * Codefox Admin (the access-feed pair below), every completion goes through
     * Admin's LLM gateway (POST /api/llm/complete) by tier, and Admin owns the
     * model, the vendor key, the limits and the prices. Not connected, AI is
     * off. No AI key or model is read here: the old ones (AI_API_KEY,
     * ANTHROPIC_API_KEY, AI_MODEL_*, PAMPAS_AI_MODEL, OPENROUTER_*) are retired
     * in @codefox/shared/env/retired.ts and named at boot.
     */
    ...accessFeedShape,
    /**
     * Codefox Admin as the suite identity provider — the origin this app
     * redirects to for login (`/api/authorize`) and redeems its code at
     * (`/api/token`). Set = Google sign-in is delegated to admin and this app
     * needs no Google client of its own; unset = the legacy direct-Google path
     * below (which stays as the rollback: unset this var and login falls back).
     *
     * Deliberately DISTINCT from `CODEFOX_AUTH_ORIGIN`: that is the access-feed +
     * LLM-gateway link (entitlements), this is login.
     */
    CODEFOX_AUTH_ISSUER: z.string().url().optional(),
    /**
     * Who manages Pampas' people (`@codefox/shared/access/people-master.ts`).
     * Blank is `pampas`: exactly as before, admission only, a new account is
     * always `member`. `admin` makes Codefox Admin the master: the role it
     * grants becomes `users.role` at each Codefox sign-in and on the worker's
     * fold (`lib/access/people-from-admin.ts`). Needs central sign-in, the
     * feed pair and ACCESS_ENFORCEMENT=enforce, or the boot refuses.
     */
    ...peopleManagedByShape("pampas"),
    /**
     * Google sign-in, the estate's LEGACY way in — being retired in favour of
     * CODEFOX_AUTH_ISSUER above. Both halves or nothing: a client id without a
     * secret cannot complete the code exchange, and half-configured would fail
     * at the callback rather than at boot.
     */
    ...googleOAuthShape,
    /**
     * Microsoft sign-in, on the same terms as Google: the client pair turns it on; a tenant on
     * ENTRA_ALLOWED_TENANTS admits its members, any other verified account meets ALLOWED_EMAIL_DOMAINS.
     */
    ...entraOAuthShape,
    /** Comma-separated domains permitted to sign in with Google or Microsoft. */
    ...signInDomainsShape,
    /**
     * The first admin of a fresh install, with a sign-in door (Codefox, or
     * Google, or Microsoft): that address's first sign-in while Pampas has no user becomes
     * the admin, and nobody else gets in before it (`lib/auth/sso.ts`,
     * `@codefox/shared/auth/first-owner`). Fennec's key and rule. Without a
     * door, `/setup`'s password form makes the admin, as before.
     */
    ...firstOwnerShape,
    /**
     * Website leads to Fennec as an env pairing (`pampas->fennec`): Fennec's
     * origin (named, or `crm.<CODEFOX_APEX>` by `withSuiteOrigins`) and the secret its website webhook checks
     * (Fennec's WEBSITE_WEBHOOK_SECRET; `foxden init` and `foxden link set` write both ends). With both, Fennec is
     * paired with no step in Settings; a pairing an Owner made in Settings still wins (`lib/destinations/pairing.ts`).
     */
    FENNEC_ORIGIN: z.string().url().optional(),
    FENNEC_WEBSITE_SECRET: z.string().min(16).optional(),
    /**
     * Private hosts and ranges a delivery may reach (lib/destinations/outbound.ts), beside FENNEC_ORIGIN's host:
     * IPs, CIDRs and host names, comma or space separated, the same setting and the same words as Corsac's and
     * Codefox Admin's. Off while unset. Link-local and cloud metadata addresses are refused whatever it says, and a
     * malformed list stops the process rather than allowing less or more than it says.
     */
    SUITE_EVENTS_PRIVATE_TARGETS: suiteEventsPrivateShape.SUITE_EVENTS_PRIVATE_TARGETS.refine(
      (v) => parsePrivateTargets(v).problems.length === 0,
      { message: "SUITE_EVENTS_PRIVATE_TARGETS takes IPs, CIDRs (/8 to /32, /7 to /128 for IPv6) and host names, never link-local or metadata addresses" },
    ),
    /** Test seam: when set, the outbound-URL guard skips every refusal (e2e against local endpoints). Never set in compose. */
    OUTBOUND_ALLOW_PRIVATE: z.string().optional(),
    /** `off` refuses publishing or reopening a form (the public demo suite); forms already live keep serving. Read by lib/forms/public-forms.ts. */
    PAMPAS_PUBLIC_FORMS: z.string().optional(),
    /**
     * The backup scripts' off-box target (deploy/backup.sh). The app never
     * touches it — it is declared here only so /api/healthz can answer
     * `backup.offbox` honestly (§10: absent ⇒ false).
     */
    BACKUP_RCLONE_REMOTE: z.string().optional(),
    /**
     * Build provenance: the commit this image was built from, stamped in by CI
     * (`--build-arg GIT_SHA`, see the Dockerfile + pampas-deploy.yml) and
     * surfaced by /api/healthz as `version` so the foxden CLI can answer
     * "which version is live". Absent on a local/dev run ⇒ version:null.
     */
    GIT_SHA: z.string().optional(),
  })
  .superRefine((v, ctx) => {
    for (const message of emailBackendIssues(v)) ctx.addIssue({ code: "custom", message });
    const captchaVars = [v.CAPTCHA_PROVIDER, v.CAPTCHA_SITE_KEY, v.CAPTCHA_SECRET].filter((x) => x !== undefined).length;
    if (captchaVars !== 0 && captchaVars !== 3)
      ctx.addIssue({ code: "custom", message: "CAPTCHA_PROVIDER, CAPTCHA_SITE_KEY and CAPTCHA_SECRET must be set together" });
    const gatewayVars = [v.CODEFOX_AUTH_ORIGIN, v.CODEFOX_AUTH_FEED_SECRET].filter((x) => x !== undefined).length;
    if (gatewayVars !== 0 && gatewayVars !== 2)
      ctx.addIssue({
        code: "custom",
        message: "CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET must be set together",
      });
    const people = peopleFromAdminIssues(v);
    if (people) ctx.addIssue({ code: "custom", path: ["PEOPLE_MANAGED_BY"], message: people });
    const googleVars = [v.GOOGLE_CLIENT_ID, v.GOOGLE_CLIENT_SECRET].filter((x) => x !== undefined).length;
    if (googleVars !== 0 && googleVars !== 2)
      ctx.addIssue({
        code: "custom",
        message: "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together",
      });
    const entraVars = [v.ENTRA_CLIENT_ID, v.ENTRA_CLIENT_SECRET].filter((x) => x !== undefined).length;
    if (entraVars !== 0 && entraVars !== 2)
      ctx.addIssue({
        code: "custom",
        message: "ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET must be set together",
      });
  })
  .transform((v) => ({ ...v, FORMS_ORIGIN: (v.FORMS_ORIGIN ?? v.BASE_URL).replace(/\/$/, ""), BASE_URL: v.BASE_URL.replace(/\/$/, "") }));

export type Env = z.infer<typeof schema>;

/**
 * Parse an environment, with what an operator should hear about it: each key the
 * suite retired for Pampas (a renamed one carried to its new name), the old AI
 * keys among them. Names only, never values.
 */
export function loadEnv(raw: Record<string, string | undefined>): { env: Env; warnings: string[] } {
  const { env: source, warnings } = applyRetiredKeys(raw, "pampas");
  // Blank means unset (compose passes optionals through as `${VAR:-}`), and any
  // suite origin this deployment did not name individually resolves from
  // CODEFOX_APEX. Both shared with every other product — @codefox/shared/env.
  const parsed = schema.parse(withSuiteOrigins(stripBlanks(source)));
  return { env: parsed, warnings };
}

export function parseEnv(raw: Record<string, string | undefined>): Env {
  return loadEnv(raw).env;
}

/** The e2e backstage is open: an explicit opt-in on a box that sends no mail. The EMAIL_BACKEND=none default alone is not. */
export function backstageOpen(e: Pick<Env, "E2E_BACKSTAGE" | "EMAIL_BACKEND">): boolean {
  return e.E2E_BACKSTAGE === "1" && e.EMAIL_BACKEND === "none";
}

/**
 * Which way AI goes on this box, in the suite's one wording (through Admin's gateway, or off), logged beside the
 * warnings as the environment is first read. Never a key's value.
 */
export function aiStateLines(e: Env): string[] {
  return describeAiState(e, { connected: adminConnected(e), services: [PAMPAS_AI] }).map((s) => s.words);
}

let cached: Env | undefined;
export function env(): Env {
  if (cached) return cached;
  const loaded = loadEnv(process.env);
  for (const line of aiStateLines(loaded.env)) console.info(`[ai] ${line}`);
  for (const warning of loaded.warnings) console.warn(`[env] ${warning}`);
  return (cached = loaded.env);
}

/**
 * The Google OAuth client, or `null` when this instance has none configured.
 *
 * The redirect URI is derived from `BASE_URL` and never from a request `Host`:
 * it must match the URI registered on the OAuth client byte for byte, and a
 * Host-derived one would let whoever sets that header choose it.
 */
export function googleOidcConfig(e: Env = env()): GoogleOidcConfig | null {
  if (!e.GOOGLE_CLIENT_ID || !e.GOOGLE_CLIENT_SECRET) return null;
  return {
    clientId: e.GOOGLE_CLIENT_ID,
    clientSecret: e.GOOGLE_CLIENT_SECRET,
    redirectUri: `${e.BASE_URL}/api/auth/google/callback`,
  };
}

/** The Microsoft Entra registration, or null unless its client pair is set, as for Google (`entraCredentials`).
 *  The redirect URI is derived from BASE_URL for the same reason as the Google one. */
export function entraConfig(e: Env = env()): EntraConfig | null {
  const credentials = entraCredentials(e);
  return credentials ? { ...credentials, redirectUri: `${e.BASE_URL}/api/auth/microsoft/callback` } : null;
}

/**
 * The suite-IdP login config, or `null` when this instance signs in directly.
 *
 * `redirectUri` is derived from `BASE_URL` (never a request `Host`): it is sent
 * to admin's `/api/authorize` and must exactly match the URI registered on the
 * `pampas` client there, so a Host-derived value would let whoever sets that
 * header choose it. The derivation is `codefoxConfigFromEnv`
 * (`@codefox/shared/auth/codefox-client`), which also strips a trailing slash
 * off `BASE_URL` (Pampas' own copy did not; a value with one could never have
 * matched the registered URI anyway).
 */
export function codefoxAuthConfig(
  e: Env = env(),
): { issuer: string; clientId: string; redirectUri: string } | null {
  return codefoxConfigFromEnv("pampas", e);
}

/**
 * Where this instance's bug reports go, or `null` when it is not wired.
 *
 * Read by the rail to decide whether to draw the button, and by the relay
 * route to sign with. `null` rather than a default: a visible control that
 * 503s reads as "this is broken" instead of "this deployment has not got that
 * yet", which is the same reason `suiteLinks` omits a product with no origin.
 */
export function bugReportDestination(e: Env = env()): { origin: string; secret: string } | null {
  return bugIntakeDestination(e as unknown as Record<string, string | undefined>);
}

/** Normalized, lowercased Workspace domains allowed to sign in. */
export function allowedEmailDomains(e: Env = env()): string[] {
  return sharedAllowedEmailDomains(e.ALLOWED_EMAIL_DOMAINS);
}

/**
 * The tenant a bug report is filed under. Pampas has no per-row tenancy column, so the instance's own org is the
 * honest answer, derived from its sign-in policy (as Corsac's `instanceOrgId` does). The bug-report route and MCP's
 * report_bug both stamp it.
 */
export function bugReportOrgId(e: Env = env()): string {
  return orgIdForDomain(allowedEmailDomains(e)[0] ?? "codefox.ai");
}

/** Who manages this instance's people: Codefox Admin, or Pampas itself (`PEOPLE_MANAGED_BY`; blank is `pampas`). */
export function peopleManagedBy(e: Pick<Env, "PEOPLE_MANAGED_BY"> = env()): "admin" | "pampas" {
  return e.PEOPLE_MANAGED_BY;
}

/**
 * Codefox Admin's People page while it manages Pampas' people, else `null`. The boot refuses `admin` without
 * Admin's issuer and origin, so in admin mode this is always a URL; the null keeps the type honest.
 */
export function adminPeopleUrl(e: Env = env()): string | null {
  if (peopleManagedBy(e) !== "admin") return null;
  return centralDirectory({ CODEFOX_AUTH_ISSUER: e.CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: e.CODEFOX_AUTH_ORIGIN })?.adminUrl ?? null;
}
