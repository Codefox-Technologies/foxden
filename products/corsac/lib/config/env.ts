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

/** The AI Corsac calls: chat on the `fast` tier only (party hints, invite suggestions). */
export const CORSAC_AI: AiUse = { service: "chat" };

/** Connected to Codefox Admin: its origin (or `admin.<CODEFOX_APEX>`) and Corsac's feed secret, the gateway's signer. */
export function adminConnected(e: { CODEFOX_AUTH_ORIGIN?: string; CODEFOX_AUTH_FEED_SECRET?: string }): boolean {
  return Boolean(e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET);
}

/** A whole number written in decimal digits: `14`, never `14.5`, `-1` or `two weeks`. */
const wholeNumber = z
  .string()
  .regex(/^\d+$/, "must be a whole number of digits")
  .transform((v) => Number(v));

/** The most either per-person daily playground cap may be set to; see `playgroundIssues`. */
export const PLAYGROUND_DAILY_CAP_CEILING = 100;

/**
 * The playground's boot rules (lib/playground.ts), each naming its variable.
 *
 * With `PLAYGROUND_MODE=on` both numbers are required, sign-in must be
 * Codefox's (the password and Google doors are dark there, so without an
 * issuer nobody could get in) with `SEED_OWNER_EMAIL` naming the operator who
 * is its only admin, and every integration that would carry a member's
 * document off this box to somebody else is refused: embedding in another
 * site, the Fennec event bridge, suite file readers and Library.
 */
export function playgroundIssues(v: {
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
  // The two daily caps have defaults (lib/playground.ts), so an operator who sets nothing gets them. What is refused is
  // a number so large it opens the door the cap exists to close: strangers hosting files and mailing from our domain.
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
    // The e2e/smoke backstage routes (app/api/dev/*, healthz/enqueue-smoke-job)
    // open only with this AND EMAIL_BACKEND=none. scripts/e2e.sh and
    // scripts/smoke.sh set it; no production compose, manifest or .env example
    // does, because `foxden init` seeds EMAIL_BACKEND=none on real installs.
    E2E_BACKSTAGE: z.enum(["0", "1"]).optional(),
    // The password first boot (/setup) needs this as ?token= (Cape's rule,
    // lib/auth/bootstrap.ts setupTokenOk). Unset in production, it stays shut.
    CORSAC_SETUP_TOKEN: z.string().min(16).optional(),
    ...resendShape, // RESEND_WEBHOOK_SECRET is the svix secret for /api/hooks/email; unset → 501
    // The suite bug-report button. Unset → the rail draws no button at all;
    // Pulse's origin comes from PULSE_ORIGIN / CODEFOX_APEX, never a second
    // variable naming the same host. See `@codefox/shared/env`.
    ...bugIntakeShape,
    // EMAIL_FROM (requiredEmailShape) unset: derived as "${ORG_NAME}" <corsac@BASE_URL-host>.

    STORAGE_DIR: z.string().default("./data"),
    // Who hosts this instance, for /trust's subprocessor list. Nothing can detect
    // it, so the operator says. Blank = no hosting row: the box is their own.
    HOSTING_PROVIDER: z.string().min(1).optional(),
    /**
     * Operator mailbox for INSTANCE-level alerts — the ones that belong to no
     * document, so `opsAlert` (which addresses a document's owner) cannot
     * carry them. Blank = instance alerts are not emailed; deploy/healthcheck.sh
     * still logs and still runs its own alert command.
     */
    OPS_EMAIL: z.string().min(1).optional(),
    // RFC 3161 anchoring kill switch — TSA endpoints are the only external
    // dependency of the sealing pipeline (spec §6).
    TSA_ENABLED: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
    /**
     * Comma-separated base64 SHA-256 SPKI pins for the configured timestamp
     * authorities. Unset = no pinning, which is what the shipped DigiCert /
     * Sectigo defaults run under: they serve RFC 3161 over http by design, so
     * the token signature is the trust and a wrong pin here would take
     * anchoring down rather than secure it. Outbound requests only —
     * third-party PDFs are verified unpinned (lib/seal/tsa.ts).
     */
    TSA_SPKI_PINS: z.string().min(1).optional(),

    // --- Codefox Admin integration (all optional; absent = the feature is off).
    // Shapes shared with every other product that speaks to the console — see
    // `@codefox/shared/env`. `shadow` is what this product acts on today: the
    // page guard logs `wouldDeny` and denies nobody (lib/access/feed.ts).
    /**
     * Central sign-in: the origin of Codefox Admin as the assertion ISSUER
     * (`/api/authorize`, `/api/token`). Set = Google sign-in is delegated to
     * admin and this instance needs no Google client of its own; unset = the
     * legacy direct-Google path below, which stays as the rollback.
     *
     * Deliberately DISTINCT from `CODEFOX_AUTH_ORIGIN` (the access-feed +
     * mirror-probe link): that is entitlements, this is login.
     */
    CODEFOX_AUTH_ISSUER: z.string().url().optional(),
    ...googleOAuthShape,
    // Microsoft sign-in, on the same terms as Google: the client pair turns it on; a tenant on
    // ENTRA_ALLOWED_TENANTS admits its members, any other verified account meets ALLOWED_EMAIL_DOMAINS.
    ...entraOAuthShape,
    ...signInDomainsShape,
    ...accessFeedShape,
    /*
     * AI, by the suite's one rule (@codefox/shared/ai/mode.ts): connected to
     * Codefox Admin (the access-feed pair above), every model call goes through
     * Admin's gateway by tier. Not connected, the AI suggestions are off and
     * Corsac's own heuristics answer, as on any self-hosted instance. No AI key
     * or model is read here; a retired one left in .env is named at boot.
     */
    /**
     * The first admin of a fresh install, with a sign-in door (Codefox, or
     * Google, or Microsoft): that address's first sign-in while Corsac has no user becomes
     * the admin, and nobody else gets in before it (`lib/auth/sso.ts`,
     * `@codefox/shared/auth/first-owner`). Fennec's key and rule. Without a
     * door, `/setup`'s password form makes the admin, as before.
     */
    ...firstOwnerShape,
    /**
     * Who manages Corsac's people: `corsac` (blank, the default; Settings →
     * People) or `admin`, where Codefox Admin invites, sets each person's role
     * and switches them back on, and every People door here refuses
     * (`lib/access/people-from-admin.ts`). `admin` needs Admin connected and
     * enforcing; the check below refuses to boot without it.
     */
    ...peopleManagedByShape("corsac"),

    // --- Suite event bridge (both halves, or the bridge is simply off)
    /**
     * Where this instance posts `@codefox/shared` contract events — today one
     * peer, Fennec's `/api/webhooks/corsac`. Distinct from the customer-facing
     * `webhooks` table on purpose: that table's payloads are a public API for
     * self-hosters and its shapes are Corsac's own, while this carries the
     * suite's shared contract and nothing else.
     */
    CODEFOX_EVENT_URL: z.string().url().optional(),
    CODEFOX_EVENT_SECRET: z.string().min(32).optional(),
    /**
     * The Fennec link (`lib/api/fennec-link.ts`), written by `foxden init` and
     * `foxden link set`. The key Fennec holds as CORSAC_API_KEY: the worker
     * keeps it live for a service agent, and revokes it when this changes or
     * goes. Unset on a box that has none, and nothing is made.
     */
    FENNEC_SERVICE_KEY: z.string().regex(/^csk_[A-Za-z0-9_-]{32,}$/, "must be a csk_ key").optional(),
    /** Fennec's activity endpoint and the secret it verifies: the worker keeps one webhook for them. Both, or none. */
    FENNEC_ACTIVITY_WEBHOOK_URL: z.string().url().optional(),
    FENNEC_ACTIVITY_WEBHOOK_SECRET: z.string().min(32).optional(),
    /**
     * The Library link (`lib/api/library-link.ts`), written by `foxden init` and `foxden link set`: the key Vulpes
     * Library holds as CORSAC_API_KEY, kept live for a Vulpes Library agent as FENNEC_SERVICE_KEY is for Fennec's.
     */
    LIBRARY_SERVICE_KEY: z.string().regex(/^csk_[A-Za-z0-9_-]{32,}$/, "must be a csk_ key").optional(),
    /** The secret Library's `/api/webhooks/corsac` verifies (its CORSAC_WEBHOOK_SECRET): the worker keeps the Library agent's webhook for it. */
    LIBRARY_WEBHOOK_SECRET: z.string().min(32).optional(),
    /**
     * Products permitted to fetch this instance's files, comma-separated app
     * ids. Empty (the default) means the file endpoint serves nobody — a
     * self-hosted instance has no suite peers and must not grow one silently.
     */
    SUITE_FILE_READERS: z.string().default(""),
    /**
     * Per-peer secret for inbound file fetches, `fennec=<secret>` pairs.
     * The same secret the pair uses for events, in the reverse direction —
     * two products that exchange events share exactly one credential.
     */
    SUITE_FILE_SECRETS: z.string().default(""),
    /**
     * Vulpes Library's door (/api/suite/library and its files route): the
     * pair's one secret, the same on Library's box. Unset (the default), both
     * answer `not_configured` and no room is ever shown a signed document.
     * Who may then receive one is the admin's setting, not this key
     * (lib/library/room-delivery.ts).
     */
    ...libraryCorsacShape,
    /**
     * Vulpes Library's origin, for filing signed documents there
     * (`/api/suite/documents`), or library.<apex>; with the secret above
     * it makes filing possible, and an admin's setting makes it happen.
     */
    LIBRARY_ORIGIN: z.string().url().optional(),
    /**
     * Origins allowed to frame the signing page (embedded signing), comma or
     * space separated, exact origins only. Set, it overrides the admin setting
     * (Settings → Organization); empty (the default) defers to that setting,
     * whose own default is nobody. Never a wildcard (lib/embed/origins.ts).
     */
    EMBED_ALLOWED_ORIGINS: z.string().default(""),
    /**
     * Private hosts and ranges a webhook may reach (lib/webhooks/service.ts): Vulpes Library or an agent on the
     * same office network. IPs, CIDRs and host names, comma or space separated, the same setting and the same
     * words as Codefox Admin's. Off while unset: a webhook then goes only to a public address. Link-local and
     * cloud metadata addresses are refused whatever it says, and a malformed list stops the process rather than
     * allowing less or more than it says.
     */
    SUITE_EVENTS_PRIVATE_TARGETS: suiteEventsPrivateShape.SUITE_EVENTS_PRIVATE_TARGETS.refine(
      (v) => parsePrivateTargets(v).problems.length === 0,
      { message: "SUITE_EVENTS_PRIVATE_TARGETS takes IPs, CIDRs (/8 to /32, /7 to /128 for IPv6) and host names, never link-local or metadata addresses" },
    ),

    // --- The public playground (lib/playground.ts). Unset is every other
    // install, exactly as before; `on` is the one shared install where anyone
    // with a free Codefox Cloud account uses Corsac for themselves: each member
    // sees only their own paper, sends only to their own address, and their
    // documents are deleted after PLAYGROUND_RETENTION_DAYS. Any other value
    // refuses to boot (the enum), and `on` refuses without the two numbers
    // below, which have no defaults on purpose.
    PLAYGROUND_MODE: z.enum(["on"]).optional(),
    /** Days a playground document lives, counted from its creation (we deploy 14). */
    PLAYGROUND_RETENTION_DAYS: wholeNumber.optional(),
    /** AI calls one person may make per UTC day on the playground (we deploy 20). 0 turns AI off for everyone. */
    PLAYGROUND_AI_DAILY_LIMIT: wholeNumber.optional(),
    /** PDFs one person may upload per UTC day on the playground (default 10, lib/playground.ts). 0 turns uploading off. At most 100. */
    PLAYGROUND_UPLOAD_DAILY_LIMIT: wholeNumber.optional(),
    /** Documents one person may send per UTC day on the playground (default 10, lib/playground.ts). 0 turns sending off. At most 100. */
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
 * Blank means unset before anything else looks at it.
 *
 * compose.prod.yaml passes every optional value as `VAR: ${VAR:-}`, so a
 * variable simply absent from /opt/corsac/.env arrives as an EMPTY STRING, not
 * as undefined — and `z.string().url().optional()` refuses "", which would turn
 * an integration the operator never configured into a boot failure. Handled
 * once here (`stripBlanks`, shared with every other product) rather than by
 * wrapping each optional field, so a blank REQUIRED variable also reports as
 * missing — which is what it is — instead of as malformed.
 *
 * `withSuiteOrigins` then fills CODEFOX_AUTH_ORIGIN from CODEFOX_APEX when the
 * deployment set the apex and not the origin — the example has advertised the
 * apex since it was added to the suite, and until now this was the one product
 * that read it as nothing. A named origin still wins; no apex changes nothing.
 */
export function parseEnv(raw: Record<string, string | undefined>): Env {
  return schema.parse(withSuiteOrigins(stripBlanks(raw)));
}

/**
 * What an operator should hear about the raw environment: the retired AI keys still set, which nothing reads. Names
 * only. Raw, not parsed: the schema no longer declares those keys, so parsing drops them.
 */
export function envWarnings(raw: Record<string, string | undefined>): string[] {
  const ignoredKeys = leftoverAiKeys(raw);
  return ignoredKeys.length ? [ignoredAiKeysWarning(ignoredKeys)] : [];
}

/** The e2e backstage is open: an explicit opt-in on a box that sends no mail. A seeded EMAIL_BACKEND=none alone is not. */
export function backstageOpen(e: Pick<Env, "E2E_BACKSTAGE" | "EMAIL_BACKEND">): boolean {
  return e.E2E_BACKSTAGE === "1" && e.EMAIL_BACKEND === "none";
}

/**
 * No mail backend: every message stops at the transport. `foxden init` seeds this, `foxden email set` ends it.
 * The suite's one test (`mailConfigured`, packages/shared/src/email/outcome.ts), read the other way round. The
 * e2e backstage reads every suppressed message from the dev mailbox, so there it counts as captured, not off.
 */
export function mailIsOff(e: Pick<Env, "EMAIL_BACKEND" | "E2E_BACKSTAGE"> = env()): boolean {
  return !mailConfigured(e, { captured: backstageOpen(e) });
}

/**
 * An emailed code can never reach a visitor: mail is off, and no e2e backstage
 * reads the suppressed copy back. What a direct link, whose visitor proves their
 * address with such a code, is refused on.
 */
export function codesCannotArrive(e: Pick<Env, "E2E_BACKSTAGE" | "EMAIL_BACKEND"> = env()): boolean {
  return mailIsOff(e) && !backstageOpen(e);
}

/**
 * Which way AI goes on this box, in the suite's one wording (through Admin's gateway, or off), logged beside the
 * warnings as the environment is first read. Never a key's value.
 */
export function aiStateLines(e: Env): string[] {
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

/** The Google OAuth client, or null when this instance has none configured.
 *  The redirect URI is derived from BASE_URL and never from a request Host: it
 *  must match the URI registered on the OAuth client byte for byte, and a
 *  Host-derived one would let whoever sets that header choose it. */
export function googleOidcConfig(e: Env = env()): GoogleOidcConfig | null {
  if (!e.GOOGLE_CLIENT_ID || !e.GOOGLE_CLIENT_SECRET) return null;
  return {
    clientId: e.GOOGLE_CLIENT_ID,
    clientSecret: e.GOOGLE_CLIENT_SECRET,
    redirectUri: relayRedirectUri(e, "corsac.google", `${e.BASE_URL.replace(/\/+$/, "")}/api/auth/google/callback`),
  };
}

/** The Microsoft Entra registration, or null unless its client pair is set, as for Google (`entraCredentials`).
 *  The redirect URI is derived from BASE_URL for the same reason as the Google one. */
export function entraConfig(e: Env = env()): EntraConfig | null {
  const credentials = entraCredentials(e);
  return credentials ? { ...credentials, redirectUri: `${e.BASE_URL.replace(/\/+$/, "")}/api/auth/microsoft/callback` } : null;
}

/** Central sign-in through Codefox Admin, or null when this instance has not
 *  cut over. The client id is fixed: admin registers the `corsac` client with
 *  this exact redirect URI (`modules/oidc/clients.ts`), and the URI is derived
 *  from BASE_URL for the same reason as the Google one above. The derivation
 *  itself is `codefoxConfigFromEnv` (`@codefox/shared/auth/codefox-client`). */
export function codefoxAuthConfig(
  e: Env = env(),
): { issuer: string; clientId: string; redirectUri: string } | null {
  return codefoxConfigFromEnv("corsac", e);
}

/** Admin's People page when this instance signs in through Admin, else null —
 *  Settings → People then points there instead of offering its own invite
 *  form. See `centralDirectory` in @codefox/shared/access. */
export function centralDirectoryConfig(e: Env = env()): CentralDirectory | null {
  const { CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN } = e;
  return centralDirectory({ CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN });
}

/** Pinned TSA public keys, or [] when unpinned. */
export function tsaSpkiPins(e: Env = env()): string[] {
  return (e.TSA_SPKI_PINS ?? "").split(",").map((p) => p.trim()).filter(Boolean);
}

/**
 * Where this instance's bug reports go, or `null` when it is not wired.
 *
 * Read by the rail to decide whether to draw the button and by the relay route
 * to sign with. Deliberately NOT `suiteEventDestination` above: that one points
 * at whoever consumes Corsac's `document.completed`, which is Fennec, and a
 * bug report goes to Pulse. One destination variable serving two unrelated
 * counterparties is how a signed SOW ends up in a triage queue.
 */
export function bugReportDestination(e: Env = env()): { origin: string; secret: string } | null {
  return bugIntakeDestination(e as unknown as Record<string, string | undefined>);
}

/** The suite event bridge's destination, or `null` when it is not configured. */
export function suiteEventDestination(e: Env = env()): { url: string; secret: string } | null {
  return e.CODEFOX_EVENT_URL && e.CODEFOX_EVENT_SECRET
    ? { url: e.CODEFOX_EVENT_URL, secret: e.CODEFOX_EVENT_SECRET }
    : null;
}

/** Products allowed to fetch files from this instance. Empty by default. */
export function suiteFileReaders(e: Env = env()): string[] {
  return e.SUITE_FILE_READERS.split(",").map((a) => a.trim().toLowerCase()).filter(Boolean);
}

/** Vulpes Library's door secret, or `null` while the door is off. */
export function libraryCorsacSecret(e: Env = env()): string | null {
  return e.LIBRARY_CORSAC_SECRET ?? null;
}

/** Library's door for filing (origin and the pair's secret), or `null` while either is unset. */
export function libraryFilingPeer(e: Env = env()): { origin: string; secret: string } | null {
  return pairedPeer("library", "LIBRARY_CORSAC_SECRET", e as unknown as Record<string, string | undefined>);
}

/** `fennec=<secret>` pairs → the secret for one peer, or `null`. */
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

/** Normalized, lowercased Workspace domains allowed to sign in. */
export function allowedEmailDomains(e: Env = env()): string[] {
  return sharedAllowedEmailDomains(e.ALLOWED_EMAIL_DOMAINS);
}
