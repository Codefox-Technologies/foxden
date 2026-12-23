import {
  accessFeedShape,
  allowedEmailDomains as sharedAllowedEmailDomains,
  appSecretShape,
  bugIntakeDestination,
  bugIntakeShape,
  capeFennecShape,
  firstOwnerShape,
  growthCapeShape,
  libraryCapeShape,
  peopleManagedByShape,
  optionalSignInDomainsShape,
  emailBackendIssues,
  emailShape,
  stripBlanks,
  withSuiteOrigins,
} from "@codefox/shared/env";
import { centralDirectory, peopleFromAdminIssues } from "@codefox/shared/access";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { codefoxConfigFromEnv } from "@codefox/shared/auth/codefox-client.ts";
import { z } from "zod/v3";
import { driverConfig, voiceDriverSchema } from "@/lib/driver/config";
import { ed25519PublicKey } from "@/lib/driver/ed25519";

/**
 * Three regions that are easy to conflate: the account's (`CAPE_TWILIO_REGION`), which its API keys and REST host belong to; the
 * conference mixing region (`CAPE_TWILIO_CONFERENCE_REGION`), where a call's media meets; and the browser edge
 * (`CAPE_TWILIO_SDK_EDGE`), where a softphone enters Twilio's network. The lists are Twilio's documented values.
 */
const TWILIO_CONFERENCE_REGIONS = ["us1", "ie1", "de1", "sg1", "br1", "au1", "jp1"] as const;
/**
 * Twilio's processing regions: "Regions without a dedicated processing region (br1, de1, jp1, sg1, us2) process in US1" (Twilio
 * docs).
 */
const TWILIO_ACCOUNT_REGIONS = ["us1", "ie1", "au1"] as const;
export type TwilioAccountRegion = typeof TWILIO_ACCOUNT_REGIONS[number];
const TWILIO_SDK_EDGES = ["ashburn", "dublin", "frankfurt", "singapore", "sydney", "tokyo", "sao-paulo", "umatilla", "roaming"] as const;

const schema = z
  .object({
    NODE_ENV: z.string().optional(),
    DATABASE_URL: z.string().url(),
    ...appSecretShape,
    BASE_URL: z.string().url(),
    ORG_NAME: z.string().min(1),
    // Loopback is a transport boundary, not authentication. An absent secret refuses the worker/listener and every RPC;
    // the port enables nothing.
    CAPE_ENGINE_SECRET: z.string().min(32).optional(),
    CAPE_ENGINE_PORT: z.coerce.number().int().min(1024).max(65535).default(3319),
    // Set (compose: /run/cape/engine.sock on a volume app and engine share), the engine listens on this Unix socket
    // instead of 127.0.0.1:CAPE_ENGINE_PORT and the app calls it there. File mode 0600 under Cape's uid, plus the secret
    // above, is the boundary. Unset (the spike, the tests): loopback TCP as before.
    CAPE_ENGINE_SOCKET: z.string().regex(/^\/[^\0]*$/, "an absolute path").max(100).optional(),
    // Set, the password first boot (`/setup`) needs `?token=` to match, so the first visitor of a fresh instance cannot
    // make themselves its admin. With Codefox sign-in this opens nothing. Remove it once the first admin exists.
    CAPE_SETUP_TOKEN: z.string().min(16).optional(),
    // The first admin of a fresh install: whoever signs in with Codefox as this address while Cape has no user yet.
    // Their sign-in also makes the tenant, client and queue, as the password first boot does (`lib/auth/sso.ts`).
    ...firstOwnerShape,
    // Each Next process accepts exactly one webhook class. `all`, the single-process mode, is an explicit value, so a
    // deployment has to say it rather than fall into it.
    CAPE_WEBHOOK_POOL: z.enum(["instructions", "callbacks", "all"]).optional(),
    // The agent console's own origin, when it is not BASE_URL: BASE_URL is the public origin Twilio signs against,
    // while the console needs HTTPS for the microphone and may sit on a private one.
    CAPE_CONSOLE_ORIGIN: z.string().url().optional(),
    // DEPRECATED: does nothing. Read only so the engine can say so at boot; `deploy/preflight.sh` refuses it on a
    // production box, as a sign that a test .env was copied there.
    CAPE_M0_RECORDING_EXPERIMENT: z.string().optional(),
    // TEST-ONLY. Shortens the 120 s max wait for the harness's `timeout` scenario. Never set it on a line that takes
    // real callers.
    CAPE_TEST_ONLY_MAX_WAIT_SECONDS: z.coerce.number().int().min(10).max(600).optional(),
    // Outbound calls (the dial pad). Unset = refused (`outbound_off`): an instance places no call until it says so. `1`
    // is what Admin's switch for it writes (Server › Products › Cape); `on` is the older spelling, read the same.
    CAPE_OUTBOUND: z.enum(["on", "1"]).optional(),
    // TEST-ONLY, the spike's real-call harness: the one number of ours the lawful-call admission lets an outbound
    // call reach (rules 2 and 3), so the harness can call itself. Every admission it passes says so. Never set it on
    // an instance that takes real calls.
    CAPE_TEST_ONLY_SELF_DIAL_E164: z.string().regex(/^\+[1-9]\d{6,14}$/).optional(),
    // An operator-allowed, logged override of the consent evidence rule for the instance owner's own B2B sales calls.
    // Calling hours and do-not-call still apply. Unset = the setting cannot be switched on and is never honoured.
    CAPE_OWN_B2B_SALES: z.enum(["allowed"]).optional(),
    // TEST-ONLY: consult a colleague on a driver with no real-call evidence that a caller on hold is cut off from the
    // room (`VoiceDriver.isolatesHeldMember`). The worker refuses to start with it in production.
    CAPE_TEST_ONLY_ASSUME_HELD_ISOLATION: z.enum(["1"]).optional(),
    // TEST-ONLY: consult an outside number on a driver with no real-call evidence for it
    // (`VoiceDriver.consultsExternal`). The worker refuses to start with it in production.
    CAPE_TEST_ONLY_ASSUME_EXTERNAL_CONSULT: z.enum(["1"]).optional(),
    // TEST-ONLY: Pause recording on a driver with no real-call evidence for it (`VoiceDriver.recordingPause`), and a
    // short pause limit. The worker refuses to start with either in production.
    CAPE_TEST_ONLY_ASSUME_RECORDING_PAUSE: z.enum(["1"]).optional(),
    CAPE_TEST_ONLY_PAUSE_LIMIT_SECONDS: z.coerce.number().int().min(1).max(900).optional(),
    // TEST-ONLY: listen, whisper and barge on a driver with no real-call evidence for each mode
    // (`VoiceDriver.supervises`). The worker refuses to start with it in production.
    CAPE_TEST_ONLY_ASSUME_SUPERVISION: z.enum(["1"]).optional(),
    // TEST-ONLY: place outbound calls on a driver no real call has proven (`VoiceDriver.placesOutboundCalls`).
    // `CAPE_OUTBOUND=on` is still needed. The worker refuses to start with it in production.
    CAPE_TEST_ONLY_ASSUME_OUTBOUND: z.enum(["1"]).optional(),
    // How far back the outage-voicemail recovery looks for `<Record>` recordings on our numbers' calls. Bounded, not a
    // full history.
    CAPE_OUTAGE_LOOKBACK_HOURS: z.coerce.number().int().min(1).max(168).default(24),
    // Unset is `after-import` wherever the driver can delete: the provider's copy is deleted once ours is imported and
    // verified, except under legal hold. `off`: the provider keeps every recording for its own default time, beyond our
    // retention. An explicit `after-import` on a driver that cannot delete refuses to start the worker.
    CAPE_PROVIDER_RECORDING_DELETE: z.enum(["off", "after-import"]).optional(),
    ...emailShape,
    /** Test seam. */
    EMAIL_FILE_DIR: z.string().optional(),
    STORAGE_DIR: z.string().default("./data"),
    // The suite bug-report button. Unset → the rail draws no button at all;
    // Pulse's origin comes from PULSE_ORIGIN / CODEFOX_APEX rather than a
    // second variable naming the same host. See `@codefox/shared/env`.
    ...bugIntakeShape,
    /** One voice driver per instance. `telnyx` needs its whole credential set plus `TELNYX_ACCOUNT_SID`. */
    CAPE_VOICE_DRIVER: voiceDriverSchema,
    /**
     * All four or none: half-configured would fail at the first real call rather than at boot. The API key pair is what the executor sends
     * with. The auth token is the webhook verifier only: it is the account's root credential, needed because `X-Twilio-Signature` is
     * computed from it. Unset, no driver is configured and nothing is originated.
     */
    TWILIO_ACCOUNT_SID: z.string().startsWith("AC").optional(),
    TWILIO_AUTH_TOKEN: z.string().min(1).optional(),
    TWILIO_API_KEY_SID: z.string().startsWith("SK").optional(),
    TWILIO_API_KEY_SECRET: z.string().min(1).optional(),
    /**
     * The TwiML Application the softphone's access tokens are scoped to: a routing fact, not a credential. Unset, no softphone
     * (`softphone_unconfigured`), so no call can be answered.
     */
    TWILIO_TWIML_APP_SID: z.string().startsWith("AP").optional(),
    /**
     * The pre-flight's own TwiML Application, whose voice URL answers `<Echo/>`. Kept apart from the join App so a pre-flight token can never
     * reach the join path. Unset, no headset check can run, so no agent can go available.
     */
    TWILIO_PREFLIGHT_APP_SID: z.string().startsWith("AP").optional(),
    /** Where Twilio mixes each call's conference. Unset, Twilio's own automatic choice. It moves the media only. */
    CAPE_TWILIO_CONFERENCE_REGION: z.enum(TWILIO_CONFERENCE_REGIONS).optional(),
    /**
     * The region the Twilio account is homed in. Unset is us1. Twilio's API keys and auth token are per region, so the four keys above must be
     * the ones made in this region.
     */
    CAPE_TWILIO_REGION: z.enum(TWILIO_ACCOUNT_REGIONS).optional(),
    /**
     * The edge agents' browsers reach Twilio through. Unset, the SDK's default (`roaming`). The `-ix` edges need an
     * Interconnect.
     */
    CAPE_TWILIO_SDK_EDGE: z.enum(TWILIO_SDK_EDGES).optional(),
    /**
     * A BYOC trunk: both outbound legs that dial a number then leave over the instance's own carrier. Unset, no `byoc` is sent. The trunk is set
     * up in the Twilio console and in the carrier's account. `byoc` is "only meaningful when `to` is a phone number", and Beta.
     */
    CAPE_TWILIO_BYOC_TRUNK_SID: z.string().regex(/^BY[0-9a-fA-F]{32}$/,
      "CAPE_TWILIO_BYOC_TRUNK_SID must be a Twilio BYOC trunk SID: BY followed by 32 hex digits").optional(),
    /**
     * Refused: the twilio library reads these two names from the process environment and rewrites every REST host to
     * `api.<edge>.<region>.twilio.com`, so a US1 key is sent to another region's API and fails. Refused rather than ignored, so no install
     * keeps either name where the library can see it.
     */
    TWILIO_REGION: z.never({ message: "TWILIO_REGION is no longer accepted (20 Oct 2026): the twilio library reads it too and moves every REST call to that region's API, where a US1 key fails; unset it, and set CAPE_TWILIO_CONFERENCE_REGION for where conferences are mixed" }).optional(),
    TWILIO_EDGE: z.never({ message: "TWILIO_EDGE is no longer accepted (20 Oct 2026): the twilio library reads it too and moves every REST call to that edge; unset it, and set CAPE_TWILIO_SDK_EDGE for the softphone's browser edge" }).optional(),
    /**
     * Experiments only (`scripts/experiments/crash.ts`). Refused under NODE_ENV=production and for any non-loopback origin, so it cannot
     * redirect real credentials anywhere.
     */
    CAPE_TWILIO_API_BASE: z.string().url().optional(),
    /**
     * All four or none. The public key is the account's Ed25519 key, 32 raw bytes in base64. A signature proves only the account, so a
     * callback is ours only when its `ConnectionId` names the TeXML application. The connection id is the credential connection the
     * softphone registers on. Read these through `lib/config/provider.ts`, never directly: any `TELNYX_*` here makes the environment the
     * whole source, and none makes the saved account it.
     */
    TELNYX_API_KEY: z.string().min(1).optional(),
    TELNYX_PUBLIC_KEY: z.string().refine(v => ed25519PublicKey(v) !== null,
      "TELNYX_PUBLIC_KEY must be the account's Ed25519 public key: 32 bytes, base64").optional(),
    TELNYX_TEXML_APP_ID: z.string().min(1).optional(),
    TELNYX_CONNECTION_ID: z.string().min(1).optional(),
    /**
     * The voice every TeXML `<Say>` speaks in, in Telnyx's provider-prefixed form (`Polly.<Voice>-Neural`,
     * `Telnyx.<Model>.<Voice>`).
     */
    CAPE_TELNYX_VOICE: z.string().regex(/^(man|woman|alice|[A-Za-z]+(\.[A-Za-z0-9_-]+){1,3})$/,
      "CAPE_TELNYX_VOICE must be a TeXML <Say> voice such as Polly.Ayanda-Neural").optional(),
    /**
     * The voice every TwiML `<Say>` speaks in. Unset is `Polly.Ayanda-Neural` with `language="en-ZA"`; a voice here is sent alone; `default`
     * sends no voice attribute (Twilio's Console default).
     */
    CAPE_TWILIO_VOICE: z.string().regex(/^(default|man|woman|alice|[A-Za-z]+(\.[A-Za-z0-9_-]+){1,3})$/,
      "CAPE_TWILIO_VOICE must be a TwiML <Say> voice such as Polly.Ayanda-Neural, or default").optional(),
    /**
     * Refused: it named a URL of Telnyx's authenticated Media API, which their TeXML fetcher cannot read, so every hold played an error prompt
     * and then silence. Refused rather than ignored, so an instance that set it learns its holds are Cape-hosted.
     */
    CAPE_TELNYX_HOLD_MEDIA: z.never({ message: "CAPE_TELNYX_HOLD_MEDIA is no longer accepted: a Telnyx Media Storage URL is not a HoldUrl Telnyx can fetch (7 Oct 2026); unset it; holds use Cape's /api/voice/telnyx/hold-music" }).optional(),
    /**
     * The `AccountSid` (a UUID) every TeXML delivery carries and every TeXML REST path names. An instance that runs on Telnyx needs it; intake
     * alone does not. Not a secret.
     */
    TELNYX_ACCOUNT_SID: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      "TELNYX_ACCOUNT_SID must be the account's id: a lowercase UUID").optional(),
    /**
     * Tests only. Refused under NODE_ENV=production and for any non-loopback origin, so it cannot send the API key
     * anywhere else.
     */
    CAPE_TELNYX_API_BASE: z.string().url().optional(),
    /**
     * The access feed's pair is also Cape's link to the Foxden Admin AI gateway. Reachable is not on: nothing about a call is sent until an
     * admin switches it on in Settings → Recording and AI. Unset, AI is off; there is no own-key path.
     */
    ...accessFeedShape,
    /**
     * Login. Unset = password only, which is also the rollback. DISTINCT from `CODEFOX_AUTH_ORIGIN`, which is the
     * access-feed link.
     */
    CODEFOX_AUTH_ISSUER: z.string().url().optional(),
    /**
     * `admin`: Foxden Admin is the master of Cape's people, and Cape's own invite, role and deactivate doors refuse. Needs
     * CODEFOX_AUTH_ISSUER, the feed pair and ACCESS_ENFORCEMENT=enforce, or the boot refuses.
     */
    ...peopleManagedByShape("cape"),
    // Unset is an empty list, never a refusal.
    ...optionalSignInDomainsShape,
    /** deploy/backup.sh's off-box target. Declared here only so the health check can answer `backup.offbox`. */
    BACKUP_RCLONE_REMOTE: z.string().optional(),
    /**
     * The Fennec link. One secret per pair; unset, nothing is sent, looked up or served. Set, each client still has to
     * be switched on.
     */
    ...capeFennecShape,
    FENNEC_ORIGIN: z.string().url().optional(),
    /**
     * The Library pair: Library reads the notes of a customer call. One secret per pair; unset, the door answers
     * nothing.
     */
    ...libraryCapeShape,
    /**
     * The Growth pair: Growth puts people on call lists, and Cape asks it before each dial whether the person is still in. One secret per
     * pair; unset, the door answers nothing and Cape asks nothing.
     */
    ...growthCapeShape,
    GROWTH_ORIGIN: z.string().url().optional(),
    /** The commit this image was built from, stamped by CI. Absent on a local run: version is null. */
    GIT_SHA: z.string().optional(),
  })
  .superRefine((v, ctx) => {
    for (const message of emailBackendIssues(v)) ctx.addIssue({ code: "custom", message });
    const twilioVars = [
      v.TWILIO_ACCOUNT_SID,
      v.TWILIO_AUTH_TOKEN,
      v.TWILIO_API_KEY_SID,
      v.TWILIO_API_KEY_SECRET,
    ].filter((x) => x !== undefined).length;
    if (twilioVars !== 0 && twilioVars !== 4)
      ctx.addIssue({
        code: "custom",
        message:
          "TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_API_KEY_SID and TWILIO_API_KEY_SECRET must be set together",
      });
    const telnyxVars = [v.TELNYX_API_KEY, v.TELNYX_PUBLIC_KEY, v.TELNYX_TEXML_APP_ID, v.TELNYX_CONNECTION_ID].filter((x) => x !== undefined).length;
    if (telnyxVars !== 0 && telnyxVars !== 4)
      ctx.addIssue({
        code: "custom",
        message: "TELNYX_API_KEY, TELNYX_PUBLIC_KEY, TELNYX_TEXML_APP_ID and TELNYX_CONNECTION_ID must be set together",
      });
    // With no TELNYX_* at all, the account is the one saved in Settings → Provider (`lib/config/provider.ts`); with any,
    // the environment is the whole source and must be complete: the two are never merged.
    if (v.CAPE_VOICE_DRIVER === "telnyx" && (telnyxVars !== 0 || v.TELNYX_ACCOUNT_SID) && (telnyxVars !== 4 || !v.TELNYX_ACCOUNT_SID))
      ctx.addIssue({
        code: "custom",
        message: "CAPE_VOICE_DRIVER=telnyx needs TELNYX_API_KEY, TELNYX_PUBLIC_KEY, TELNYX_TEXML_APP_ID, TELNYX_CONNECTION_ID and TELNYX_ACCOUNT_SID",
      });
    if (v.CAPE_TELNYX_API_BASE !== undefined &&
        (v.NODE_ENV === "production" || !["127.0.0.1", "localhost"].includes(new URL(v.CAPE_TELNYX_API_BASE).hostname)))
      ctx.addIssue({ code: "custom", message: "CAPE_TELNYX_API_BASE is a test seam: loopback only, never in production" });
    if (v.CAPE_TWILIO_API_BASE !== undefined &&
        (v.NODE_ENV === "production" || !["127.0.0.1", "localhost"].includes(new URL(v.CAPE_TWILIO_API_BASE).hostname)))
      ctx.addIssue({ code: "custom", message: "CAPE_TWILIO_API_BASE is an experiment seam: loopback only, never in production" });
    // Cape signs requests to these and trusts what comes back. In production they are https, unless they are this box's
    // own loopback (the spike reaches Admin that way).
    for (const key of ["FENNEC_ORIGIN", "CODEFOX_AUTH_ORIGIN"] as const) {
      const origin = v[key];
      const host = origin ? new URL(origin).hostname : "";
      if (v.NODE_ENV === "production" && origin && new URL(origin).protocol !== "https:" &&
          !["127.0.0.1", "localhost", "[::1]"].includes(host) && !host.endsWith(".localhost"))
        ctx.addIssue({ code: "custom", message: `${key} must be https in production (or this box's loopback)` });
    }
    const gatewayVars = [v.CODEFOX_AUTH_ORIGIN, v.CODEFOX_AUTH_FEED_SECRET].filter((x) => x !== undefined).length;
    if (gatewayVars !== 0 && gatewayVars !== 2)
      ctx.addIssue({
        code: "custom",
        message: "CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET must be set together",
      });
    const peopleIssue = peopleFromAdminIssues(v);
    if (peopleIssue) ctx.addIssue({ code: "custom", path: ["PEOPLE_MANAGED_BY"], message: peopleIssue });
  })
  .transform((v) => ({ ...v, BASE_URL: v.BASE_URL.replace(/\/$/, "") }));

export type Env = z.infer<typeof schema>;

export function parseEnv(raw: Record<string, string | undefined>): Env {
  // Blank means unset: compose passes optionals through as `${VAR:-}`.
  return schema.parse(withSuiteOrigins(stripBlanks(raw)));
}

/**
 * The shared address a hosted Foxden gave Cape (`calls.<CODEFOX_APEX>`) when BASE_URL has moved off it to the customer's
 * own domain, else null. tenant.sh keeps that address passing `/api/` through, and a number or TwiML App set up before
 * the move still calls it: Twilio signs the URL it called, so a webhook is checked against this one too.
 */
export function sharedBaseUrl(e: Pick<Env, "BASE_URL">, raw: Record<string, string | undefined> = process.env): string | null {
  const shared = originFor("cape", { CODEFOX_APEX: raw.CODEFOX_APEX });
  return shared && shared !== e.BASE_URL ? shared : null;
}

let cached: Env | undefined;
export function env(): Env {
  cached ??= parseEnv(process.env);
  const { id } = driverConfig();
  if (cached.CAPE_VOICE_DRIVER !== id) cached = { ...cached, CAPE_VOICE_DRIVER: id };
  return cached;
}

/**
 * `null` is a working state, not an error: a fresh install and every unit test are in it, and the product must refuse
 * to originate from it.
 */
export interface TwilioCredentials {
  accountSid: string;
  authToken: string;
  apiKeySid: string;
  apiKeySecret: string;
  sdkEdge: string | null;
  conferenceRegion: string | null;
  region: TwilioAccountRegion;
  /** A BYOC trunk SID (`CAPE_TWILIO_BYOC_TRUNK_SID`) outbound PSTN legs terminate through, or null for Twilio's own termination. */
  byocTrunkSid: string | null;
}

export function twilioCredentials(e: Env = env()): TwilioCredentials | null {
  if (!e.TWILIO_ACCOUNT_SID || !e.TWILIO_AUTH_TOKEN || !e.TWILIO_API_KEY_SID || !e.TWILIO_API_KEY_SECRET)
    return null;
  return {
    accountSid: e.TWILIO_ACCOUNT_SID,
    authToken: e.TWILIO_AUTH_TOKEN,
    apiKeySid: e.TWILIO_API_KEY_SID,
    apiKeySecret: e.TWILIO_API_KEY_SECRET,
    sdkEdge: e.CAPE_TWILIO_SDK_EDGE ?? null,
    conferenceRegion: e.CAPE_TWILIO_CONFERENCE_REGION ?? null,
    region: e.CAPE_TWILIO_REGION ?? "us1",
    byocTrunkSid: e.CAPE_TWILIO_BYOC_TRUNK_SID ?? null,
  };
}

export interface TelnyxCredentials {
  apiKey: string;
  publicKey: string;
  texmlAppId: string;
  connectionId: string;
}

/** The account the engine binds under and the REST API names; null when not configured (intake-only). */
export function telnyxAccountSid(e: Env = env()): string | null {
  return e.TELNYX_ACCOUNT_SID ?? null;
}

export function telnyxCredentials(e: Env = env()): TelnyxCredentials | null {
  if (!e.TELNYX_API_KEY || !e.TELNYX_PUBLIC_KEY || !e.TELNYX_TEXML_APP_ID || !e.TELNYX_CONNECTION_ID) return null;
  return { apiKey: e.TELNYX_API_KEY, publicKey: e.TELNYX_PUBLIC_KEY, texmlAppId: e.TELNYX_TEXML_APP_ID, connectionId: e.TELNYX_CONNECTION_ID };
}

/**
 * `redirectUri` is derived from configuration, never a request `Host`: it must exactly match the URI registered on Admin. The origin is
 * `CAPE_CONSOLE_ORIGIN` when the console has its own, else `BASE_URL`: where the state cookie was set and the session must land.
 */
export function codefoxAuthConfig(
  e: Env = env(),
): { issuer: string; clientId: string; redirectUri: string } | null {
  return codefoxConfigFromEnv("cape", e, { operatorOrigin: e.CAPE_CONSOLE_ORIGIN });
}

export function peopleAdminUrl(e: Env = env()): string | null {
  if (e.PEOPLE_MANAGED_BY !== "admin") return null;
  return centralDirectory({ CODEFOX_AUTH_ISSUER: e.CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: e.CODEFOX_AUTH_ORIGIN })?.adminUrl ?? null;
}

/** `null` when it is not wired, rather than a default: a visible control that 503s reads as "this is broken". */
export function bugReportDestination(e: Env = env()): { origin: string; secret: string } | null {
  return bugIntakeDestination(e as unknown as Record<string, string | undefined>);
}

export function allowedEmailDomains(e: Env = env()): string[] {
  return sharedAllowedEmailDomains(e.ALLOWED_EMAIL_DOMAINS ?? "");
}
