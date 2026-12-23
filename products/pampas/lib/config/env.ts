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
import { pampasGrowthShape } from "@codefox/shared/env";
import { pampasSechuraShape } from "@codefox/shared/env";
import { parsePrivateTargets } from "@codefox/shared/net/outbound.ts";
import { centralDirectory } from "@codefox/shared/access/directory.ts";
import { peopleFromAdminIssues } from "@codefox/shared/access/people-master.ts";
import { applyRetiredKeys } from "@codefox/shared/env/retired.ts";
import { orgIdForDomain } from "@codefox/shared/tenancy";
import { z } from "zod/v3";

const PAMPAS_AI: AiUse = { service: "chat" };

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
    ...accessFeedShape,
    /** Deliberately distinct from `CODEFOX_AUTH_ORIGIN`, the access-feed and AI-gateway link. */
    CODEFOX_AUTH_ISSUER: z.string().url().optional(),
    ...peopleManagedByShape("pampas"),
    /**
     * Google sign-in, the older way in. Both halves or nothing: half-configured would fail at the callback
     * rather than at boot.
     */
    ...googleOAuthShape,
    ...entraOAuthShape,
    /** Comma-separated domains permitted to sign in with Google or Microsoft. */
    ...signInDomainsShape,
    ...firstOwnerShape,
    /** Set, this pairing wins over one made in Settings (`lib/destinations/pairing.ts`). */
    FENNEC_ORIGIN: z.string().url().optional(),
    FENNEC_WEBSITE_SECRET: z.string().min(16).optional(),
    GROWTH_ORIGIN: z.string().url().optional(),
    ...pampasGrowthShape,
    ...pampasSechuraShape,
    /** Link-local and cloud metadata addresses are refused whatever this says, and a malformed list stops the process. */
    SUITE_EVENTS_PRIVATE_TARGETS: suiteEventsPrivateShape.SUITE_EVENTS_PRIVATE_TARGETS.refine(
      (v) => parsePrivateTargets(v).problems.length === 0,
      { message: "SUITE_EVENTS_PRIVATE_TARGETS takes IPs, CIDRs (/8 to /32, /7 to /128 for IPv6) and host names, never link-local or metadata addresses" },
    ),
    /** Test seam: when set, the outbound-URL guard skips every refusal (e2e against local endpoints). Never set in compose. */
    OUTBOUND_ALLOW_PRIVATE: z.string().optional(),
    /** `off` refuses publishing or reopening a form (the public demo suite); forms already live keep serving. Read by lib/forms/public-forms.ts. */
    PAMPAS_PUBLIC_FORMS: z.string().optional(),
    /** The app reads it only so the health endpoint can answer `backup.offbox`. */
    BACKUP_RCLONE_REMOTE: z.string().optional(),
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

/** The warnings carry names only, never values. */
export function loadEnv(raw: Record<string, string | undefined>): { env: Env; warnings: string[] } {
  const { env: source, warnings } = applyRetiredKeys(raw, "pampas");
  // Blank means unset (compose passes optionals through as `${VAR:-}`), and any
  // suite origin this deployment did not name individually resolves from
  // CODEFOX_APEX. Both shared with every other product — @codefox/shared/env.
  const parsed = schema.parse(withSuiteOrigins(stripBlanks(source)));
  return { env: parsed, warnings };
}

/** Never a key's value. */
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
 * The redirect URI comes from `BASE_URL`, never from a request `Host`: it must match the registered URI byte for
 * byte, and whoever sets that header could otherwise choose it.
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
 * `redirectUri` comes from `BASE_URL`, never from a request `Host`: it must match the URI registered in Admin, and
 * whoever sets that header could otherwise choose it.
 */
export function codefoxAuthConfig(
  e: Env = env(),
): { issuer: string; clientId: string; redirectUri: string } | null {
  return codefoxConfigFromEnv("pampas", e);
}

export function bugReportDestination(e: Env = env()): { origin: string; secret: string } | null {
  return bugIntakeDestination(e as unknown as Record<string, string | undefined>);
}

/** Normalized, lowercased Workspace domains allowed to sign in. */
export function allowedEmailDomains(e: Env = env()): string[] {
  return sharedAllowedEmailDomains(e.ALLOWED_EMAIL_DOMAINS);
}

export function bugReportOrgId(e: Env = env()): string {
  return orgIdForDomain(allowedEmailDomains(e)[0] ?? "codefox.ai");
}

/** Who manages this instance's people: Codefox Admin, or Pampas itself (`PEOPLE_MANAGED_BY`; blank is `pampas`). */
export function peopleManagedBy(e: Pick<Env, "PEOPLE_MANAGED_BY"> = env()): "admin" | "pampas" {
  return e.PEOPLE_MANAGED_BY;
}

export function adminPeopleUrl(e: Env = env()): string | null {
  if (peopleManagedBy(e) !== "admin") return null;
  return centralDirectory({ CODEFOX_AUTH_ISSUER: e.CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: e.CODEFOX_AUTH_ORIGIN })?.adminUrl ?? null;
}
