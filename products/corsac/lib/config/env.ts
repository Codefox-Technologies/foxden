import { relayRedirectUri } from "@codefox/shared/integrations/relay.ts";
import { mailConfigured } from "@codefox/shared/email/outcome.ts";
import { z } from "zod/v3";
import { describeAiState, ignoredAiKeysWarning, leftoverAiKeys, type AiUse } from "@codefox/shared/ai/mode.ts";
import type { EntraConfig } from "@codefox/shared/auth/entra.ts";
import type { GoogleOidcConfig } from "@codefox/shared/auth/oidc.ts";
import { codefoxConfigFromEnv } from "@codefox/shared/auth/codefox-client.ts";
import { centralDirectory, peopleFromAdminIssues, type CentralDirectory } from "@codefox/shared/access";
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
  libraryCorsacShape,
  pairedPeer,
  peopleManagedByShape,
  resendShape,
  signInDomainsShape,
  emailBackendIssues,
  requiredEmailShape,
  stripBlanks,
  suiteEventsPrivateShape,
  withSuiteOrigins,
} from "@codefox/shared/env";
import { parsePrivateTargets } from "@codefox/shared/net/outbound.ts";

/** The `fast` tier only (party hints). */
const CORSAC_AI: AiUse = { service: "chat" };

/** The gateway's calls are signed with Corsac's feed secret. */
export function adminConnected(e: { CODEFOX_AUTH_ORIGIN?: string; CODEFOX_AUTH_FEED_SECRET?: string }): boolean {
  return Boolean(e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET);
}

/** `14`, never `14.5`, `-1` or `two weeks`. */
const wholeNumber = z
  .string()
  .regex(/^\d+$/, "must be a whole number of digits")
  .transform((v) => Number(v));

/** See `playgroundIssues`. */
const PLAYGROUND_DAILY_CAP_CEILING = 100;

/**
 * With `PLAYGROUND_MODE=on` both numbers are required, sign-in must be Codefox's (the other doors are dark
 * there) with `SEED_OWNER_EMAIL` naming its only admin, and every integration that would carry a member's
 * document to somebody else is refused.
 */
function playgroundIssues(v: {
  PLAYGROUND_MODE?: "on";
  PLAYGROUND_RETENTION_DAYS?: number;
  PLAYGROUND_AI_DAILY_LIMIT?: number;
  PLAYGROUND_UPLOAD_DAILY_LIMIT?: number;
  PLAYGROUND_SEND_DAILY_LIMIT?: number;
  CODEFOX_AUTH_ISSUER?: string;
  SEED_OWNER_EMAIL?: string;
  EMBED_ALLOWED_ORIGINS?: string;
  CODEFOX_EVENT_URL?: string;
  FENNEC_SERVICE_KEY?: string;
  FENNEC_ACTIVITY_WEBHOOK_URL?: string;
  LIBRARY_SERVICE_KEY?: string;
  LIBRARY_WEBHOOK_SECRET?: string;
  GROWTH_SERVICE_KEY?: string;
  SECHURA_SERVICE_KEY?: string;
  SUITE_FILE_READERS?: string;
  LIBRARY_CORSAC_SECRET?: string;
  LIBRARY_ORIGIN?: string;
}): [string, string][] {
  if (v.PLAYGROUND_MODE !== "on") return [];
  const issues: [string, string][] = [];
  const need = (key: keyof typeof v, why: string) => {
    if (v[key] === undefined) issues.push([key, `PLAYGROUND_MODE=on needs ${key}: ${why}`]);
  };
  need("PLAYGROUND_RETENTION_DAYS", "how many days a playground document is kept (there is no default)");
  need("PLAYGROUND_AI_DAILY_LIMIT", "how many AI calls one person may make per UTC day (there is no default)");
  need("CODEFOX_AUTH_ISSUER", "the playground signs in only with Codefox");
  need("SEED_OWNER_EMAIL", "the operator's address, the playground's only manager");
  if (v.PLAYGROUND_RETENTION_DAYS === 0)
    issues.push(["PLAYGROUND_RETENTION_DAYS", "PLAYGROUND_RETENTION_DAYS must be at least 1"]);
  // Unset gets the defaults. A number too large is refused: it would let strangers host files and mail from our
  // domain.
  for (const key of ["PLAYGROUND_UPLOAD_DAILY_LIMIT", "PLAYGROUND_SEND_DAILY_LIMIT"] as const) {
    const n = v[key];
    if (n !== undefined && n > PLAYGROUND_DAILY_CAP_CEILING)
      issues.push([key, `PLAYGROUND_MODE=on refuses ${key}=${n}: more than ${PLAYGROUND_DAILY_CAP_CEILING} a person a day is an open door, not a cap (0 turns it off)`]);
  }
  const refuse = (key: keyof typeof v, what: string) => {
    if (typeof v[key] === "string" && (v[key] as string).trim() !== "")
      issues.push([key, `PLAYGROUND_MODE=on refuses ${key}: ${what} would carry members' documents off this box`]);
  };
  refuse("EMBED_ALLOWED_ORIGINS", "embedded signing");
  refuse("CODEFOX_EVENT_URL", "the suite event bridge");
  refuse("FENNEC_SERVICE_KEY", "Fennec's link");
  refuse("FENNEC_ACTIVITY_WEBHOOK_URL", "Fennec's activity webhook");
  refuse("LIBRARY_SERVICE_KEY", "Vulpes Library's key");
  refuse("LIBRARY_WEBHOOK_SECRET", "Vulpes Library's webhook");
  refuse("GROWTH_SERVICE_KEY", "Swift Growth's key");
  refuse("SECHURA_SERVICE_KEY", "Sechura Work's key");
  refuse("SUITE_FILE_READERS", "suite file readers");
  refuse("LIBRARY_CORSAC_SECRET", "Vulpes Library");
  refuse("LIBRARY_ORIGIN", "Vulpes Library");
  return issues;
}

const schema = z
  .object({
    DATABASE_URL: z.string().url(),
    ...appSecretShape,
    BASE_URL: z.string().url(),
    ORG_NAME: z.string().min(1),
    NODE_ENV: z.string().optional(),
    ...requiredEmailShape,
    // The e2e and smoke backstage routes open only with this and EMAIL_BACKEND=none. Never set it in a production
    // compose, manifest or .env example: `foxden init` seeds EMAIL_BACKEND=none on real installs.
    E2E_BACKSTAGE: z.enum(["0", "1"]).optional(),
    // The password first boot (/setup) needs this as ?token= (setupTokenOk). Unset in production, it stays shut.
    CORSAC_SETUP_TOKEN: z.string().min(16).optional(),
    ...resendShape, // RESEND_WEBHOOK_SECRET is the svix secret for /api/hooks/email; unset → 501
    // Unset: the rail draws no bug-report button. The origin comes from PULSE_ORIGIN or CODEFOX_APEX, never a
    // second variable for the same host.
    ...bugIntakeShape,
    // EMAIL_FROM unset is derived as "${ORG_NAME}" <corsac@BASE_URL-host>.

    STORAGE_DIR: z.string().default("./data"),
    // Who hosts this instance, for /trust. Nothing can detect it. Blank = no hosting row.
    HOSTING_PROVIDER: z.string().min(1).optional(),
    /**
     * For instance-level alerts, which have no document owner to go to. Blank = not emailed; deploy/healthcheck.sh
     * still runs its own alert command.
     */
    OPS_EMAIL: z.string().min(1).optional(),
    // The timestamp authorities are the only external dependency of the sealing pipeline.
    TSA_ENABLED: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
    /**
     * Comma-separated base64 SHA-256 SPKI pins. Unset = no pinning, which the default authorities need: they serve
     * RFC 3161 over http by design, the token signature is the trust, and a wrong pin would stop anchoring.
     * Outbound requests only: third-party PDFs are verified unpinned (lib/seal/tsa.ts).
     */
    TSA_SPKI_PINS: z.string().min(1).optional(),

    // Codefox Admin, all optional; absent = off. Under `shadow` the page guard logs `wouldDeny` and denies nobody
    // (lib/access/feed.ts).
    /**
     * The assertion issuer for central sign-in. Unset = the direct Google door below. Deliberately not
     * `CODEFOX_AUTH_ORIGIN`: that is entitlements, this is login.
     */
    CODEFOX_AUTH_ISSUER: z.string().url().optional(),
    ...googleOAuthShape,
    // A tenant on ENTRA_ALLOWED_TENANTS admits its members; any other verified account meets
    // ALLOWED_EMAIL_DOMAINS.
    ...entraOAuthShape,
    ...signInDomainsShape,
    ...accessFeedShape,
    /*
     * AI goes through Admin's gateway or is off. No AI key or model is read here; a retired one left in .env is
     * named at boot.
     */
    /**
     * With a sign-in door, this address's first sign-in becomes the admin and nobody gets in before it
     * (`lib/auth/sso.ts`). Without a door, `/setup`'s password form makes the admin.
     */
    ...firstOwnerShape,
    /**
     * `corsac` (blank, the default) or `admin`, where every People door here refuses
     * (`lib/access/people-from-admin.ts`). `admin` needs Admin connected and enforcing, or the check below refuses
     * to boot.
     */
    ...peopleManagedByShape("corsac"),

    // Suite event bridge: both halves, or it is off.
    /**
     * Not the customer-facing `webhooks` table on purpose: those payloads are Corsac's public API, this carries
     * the suite's shared contract.
     */
    CODEFOX_EVENT_URL: z.string().url().optional(),
    CODEFOX_EVENT_SECRET: z.string().min(32).optional(),
    /**
     * The key Fennec holds as CORSAC_API_KEY. The worker keeps it live for a service agent and revokes it when
     * this changes or goes (`lib/api/fennec-link.ts`).
     */
    FENNEC_SERVICE_KEY: z.string().regex(/^csk_[A-Za-z0-9_-]{32,}$/, "must be a csk_ key").optional(),
    /** Fennec's activity endpoint and the secret it verifies. Both, or none. */
    FENNEC_ACTIVITY_WEBHOOK_URL: z.string().url().optional(),
    FENNEC_ACTIVITY_WEBHOOK_SECRET: z.string().min(32).optional(),
    /** The key Library holds as CORSAC_API_KEY, kept live as FENNEC_SERVICE_KEY is (`lib/api/library-link.ts`). */
    LIBRARY_SERVICE_KEY: z.string().regex(/^csk_[A-Za-z0-9_-]{32,}$/, "must be a csk_ key").optional(),
    /** Library holds the same secret as CORSAC_WEBHOOK_SECRET. */
    LIBRARY_WEBHOOK_SECRET: z.string().min(32).optional(),
    /** The key Growth holds as CORSAC_API_KEY, kept live as LIBRARY_SERVICE_KEY is (`lib/api/growth-link.ts`). */
    GROWTH_SERVICE_KEY: z.string().regex(/^csk_[A-Za-z0-9_-]{32,}$/, "must be a csk_ key").optional(),
    /** The key Sechura holds as CORSAC_API_KEY, kept live as LIBRARY_SERVICE_KEY is (`lib/api/sechura-link.ts`). */
    SECHURA_SERVICE_KEY: z.string().regex(/^csk_[A-Za-z0-9_-]{32,}$/, "must be a csk_ key").optional(),
    /** Comma-separated app ids that may fetch this instance's files. Empty (the default) serves nobody. */
    SUITE_FILE_READERS: z.string().default(""),
    /** `fennec=<secret>` pairs: the same secret the pair uses for events, in the other direction. */
    SUITE_FILE_SECRETS: z.string().default(""),
    /**
     * The pair's one secret, the same on Library's box. Unset, the door answers `not_configured` and no room is
     * shown a signed document. Who may receive one is the admin's setting, not this key
     * (lib/library/room-delivery.ts).
     */
    ...libraryCorsacShape,
    /** With the secret above this makes filing possible; an admin's setting makes it happen. */
    LIBRARY_ORIGIN: z.string().url().optional(),
    /**
     * Origins allowed to frame the signing page, exact origins only, never a wildcard (lib/embed/origins.ts). Set,
     * it overrides the admin setting; empty defers to it, whose own default is nobody.
     */
    EMBED_ALLOWED_ORIGINS: z.string().default(""),
    /**
     * Private hosts and ranges a webhook may reach (IPs, CIDRs, host names). Unset, only public addresses.
     * Link-local and cloud metadata addresses are refused whatever it says, and a malformed list stops the
     * process.
     */
    SUITE_EVENTS_PRIVATE_TARGETS: suiteEventsPrivateShape.SUITE_EVENTS_PRIVATE_TARGETS.refine(
      (v) => parsePrivateTargets(v).problems.length === 0,
      { message: "SUITE_EVENTS_PRIVATE_TARGETS takes IPs, CIDRs (/8 to /32, /7 to /128 for IPv6) and host names, never link-local or metadata addresses" },
    ),

    // `on` is the shared public install: each member sees only their own paper, sends only to their own address,
    // and their documents are deleted after PLAYGROUND_RETENTION_DAYS. `on` refuses to boot without the two
    // numbers below, which have no defaults on purpose.
    PLAYGROUND_MODE: z.enum(["on"]).optional(),
    /** Counted from a document's creation. */
    PLAYGROUND_RETENTION_DAYS: wholeNumber.optional(),
    /** Per person, per UTC day. 0 turns AI off for everyone. */
    PLAYGROUND_AI_DAILY_LIMIT: wholeNumber.optional(),
    /** PDFs per person, per UTC day (default 10, at most 100). 0 turns uploading off. */
    PLAYGROUND_UPLOAD_DAILY_LIMIT: wholeNumber.optional(),
    /** Documents per person, per UTC day (default 10, at most 100). 0 turns sending off. */
    PLAYGROUND_SEND_DAILY_LIMIT: wholeNumber.optional(),
  })
  .superRefine((v, ctx) => {
    for (const message of emailBackendIssues(v)) ctx.addIssue({ code: "custom", message });
    const people = peopleFromAdminIssues(v);
    if (people) ctx.addIssue({ code: "custom", path: ["PEOPLE_MANAGED_BY"], message: people });
    for (const [key, message] of playgroundIssues(v)) ctx.addIssue({ code: "custom", path: [key], message });
  });

export type Env = z.infer<typeof schema>;

/**
 * Blank means unset: compose passes every optional value as `VAR: ${VAR:-}`, so an absent variable arrives as
 * an empty string, which `.url().optional()` would refuse. A blank required variable then reports as missing.
 * `withSuiteOrigins` fills CODEFOX_AUTH_ORIGIN from CODEFOX_APEX; a named origin wins.
 */
export function parseEnv(raw: Record<string, string | undefined>): Env {
  return schema.parse(withSuiteOrigins(stripBlanks(raw)));
}

/** Retired AI keys still set, names only. Raw, not parsed: parsing drops the keys the schema does not declare. */
export function envWarnings(raw: Record<string, string | undefined>): string[] {
  const ignoredKeys = leftoverAiKeys(raw);
  return ignoredKeys.length ? [ignoredAiKeysWarning(ignoredKeys)] : [];
}

/** An explicit opt-in on a box that sends no mail. A seeded EMAIL_BACKEND=none alone is not enough. */
export function backstageOpen(e: Pick<Env, "E2E_BACKSTAGE" | "EMAIL_BACKEND">): boolean {
  return e.E2E_BACKSTAGE === "1" && e.EMAIL_BACKEND === "none";
}

/**
 * Every message stops at the transport. The same test as `mailConfigured`
 * (packages/shared/src/email/outcome.ts), inverted. Under the e2e backstage mail counts as captured, not off.
 */
export function mailIsOff(e: Pick<Env, "EMAIL_BACKEND" | "E2E_BACKSTAGE"> = env()): boolean {
  return !mailConfigured(e, { captured: backstageOpen(e) });
}

/**
 * Mail is off and no e2e backstage reads the message back. A direct link is refused on this, because its
 * visitor proves their address with such a code.
 */
export function codesCannotArrive(e: Pick<Env, "E2E_BACKSTAGE" | "EMAIL_BACKEND"> = env()): boolean {
  return mailIsOff(e) && !backstageOpen(e);
}

/** Never a key's value. */
function aiStateLines(e: Env): string[] {
  return describeAiState(e, { connected: adminConnected(e), services: [CORSAC_AI] }).map((s) => s.words);
}

let cached: Env | undefined;
export function env(): Env {
  if (cached) return cached;
  const parsed = parseEnv(process.env);
  for (const line of aiStateLines(parsed)) console.info(`[ai] ${line}`);
  for (const warning of envWarnings(process.env)) console.warn(`[env] ${warning}`);
  return (cached = parsed);
}

/**
 * The redirect URI is derived from BASE_URL, never from a request Host: it must match the registered URI byte
 * for byte, and whoever sets that header could otherwise choose it.
 */
export function googleOidcConfig(e: Env = env()): GoogleOidcConfig | null {
  if (!e.GOOGLE_CLIENT_ID || !e.GOOGLE_CLIENT_SECRET) return null;
  return {
    clientId: e.GOOGLE_CLIENT_ID,
    clientSecret: e.GOOGLE_CLIENT_SECRET,
    redirectUri: relayRedirectUri(e, "corsac.google", `${e.BASE_URL.replace(/\/+$/, "")}/api/auth/google/callback`),
  };
}

/** The redirect URI is derived from BASE_URL for the same reason as the Google one. */
export function entraConfig(e: Env = env()): EntraConfig | null {
  const credentials = entraCredentials(e);
  return credentials ? { ...credentials, redirectUri: `${e.BASE_URL.replace(/\/+$/, "")}/api/auth/microsoft/callback` } : null;
}

/**
 * Null when this instance has not cut over. Admin registers the `corsac` client with this exact redirect URI
 * (`modules/oidc/clients.ts`).
 */
export function codefoxAuthConfig(
  e: Env = env(),
): { issuer: string; clientId: string; redirectUri: string } | null {
  return codefoxConfigFromEnv("corsac", e);
}

/** Null unless this instance signs in through Admin. */
export function centralDirectoryConfig(e: Env = env()): CentralDirectory | null {
  const { CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN } = e;
  return centralDirectory({ CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN });
}

/** [] when unpinned. */
export function tsaSpkiPins(e: Env = env()): string[] {
  return (e.TSA_SPKI_PINS ?? "").split(",").map((p) => p.trim()).filter(Boolean);
}

/**
 * Null when not wired. Deliberately not `suiteEventDestination`: that one is Fennec, a bug report goes to
 * Pulse, and one variable for both would put a signed document's event in a triage queue.
 */
export function bugReportDestination(e: Env = env()): { origin: string; secret: string } | null {
  return bugIntakeDestination(e as unknown as Record<string, string | undefined>);
}

/** Null when it is not configured. */
export function suiteEventDestination(e: Env = env()): { url: string; secret: string } | null {
  return e.CODEFOX_EVENT_URL && e.CODEFOX_EVENT_SECRET
    ? { url: e.CODEFOX_EVENT_URL, secret: e.CODEFOX_EVENT_SECRET }
    : null;
}

export function suiteFileReaders(e: Env = env()): string[] {
  return e.SUITE_FILE_READERS.split(",").map((a) => a.trim().toLowerCase()).filter(Boolean);
}

/** Null while the door is off. */
export function libraryCorsacSecret(e: Env = env()): string | null {
  return e.LIBRARY_CORSAC_SECRET ?? null;
}

/** Null while the origin or the secret is unset. */
export function libraryFilingPeer(e: Env = env()): { origin: string; secret: string } | null {
  return pairedPeer("library", "LIBRARY_CORSAC_SECRET", e as unknown as Record<string, string | undefined>);
}

export function suiteFileSecretFor(app: string, e: Env = env()): string | null {
  for (const entry of e.SUITE_FILE_SECRETS.split(",")) {
    const eq = entry.indexOf("=");
    if (eq <= 0) continue;
    if (entry.slice(0, eq).trim().toLowerCase() === app) {
      const secret = entry.slice(eq + 1).trim();
      if (secret) return secret;
    }
  }
  return null;
}

/** Lowercased domains allowed to sign in. */
export function allowedEmailDomains(e: Env = env()): string[] {
  return sharedAllowedEmailDomains(e.ALLOWED_EMAIL_DOMAINS);
}
