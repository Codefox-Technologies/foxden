import {
  accessFeedShape,
  allowedEmailDomains as sharedAllowedEmailDomains,
  appSecretShape,
  bugIntakeDestination,
  bugIntakeShape,
  capeFennecShape,
  firstOwnerShape,
  libraryCapeShape,
  peopleManagedByShape,
  optionalSignInDomainsShape,
  emailBackendIssues,
  emailShape,
  stripBlanks,
  withSuiteOrigins,
} from "@codefox/shared/env";
import { centralDirectory, peopleFromAdminIssues } from "@codefox/shared/access";
import { codefoxConfigFromEnv } from "@codefox/shared/auth/codefox-client.ts";
import { z } from "zod/v3";
import { voiceDriverSchema } from "@/lib/driver/config";
import { ed25519PublicKey } from "@/lib/driver/ed25519";

/**
 * Twilio has three regions that are easy to conflate:
 *
 *  - the **account's** region (`CAPE_TWILIO_REGION`), which its API keys, auth
 *    token and REST host belong to: US1 (api.twilio.com) unless set, else
 *    IE1 or AU1 (`lib/driver/twilio/rest-client.ts`);
 *  - the **conference mixing** region (`CAPE_TWILIO_CONFERENCE_REGION`), where
 *    a call's media meets;
 *  - the **browser edge** (`CAPE_TWILIO_SDK_EDGE`), where an agent's
 *    softphone enters Twilio's network.
 *
 * The lists are Twilio's documented values (`<Conference region>`; Global
 * Infrastructure → Edge Locations, the public edges). Africa has neither, so a
 * South African line mixes in ie1 or de1 and its agents use dublin or frankfurt.
 */
export const TWILIO_CONFERENCE_REGIONS = ["us1", "ie1", "de1", "sg1", "br1", "au1", "jp1"] as const;
/**
 * The regions a Twilio account can be homed in: Twilio's processing regions. "Regions without a dedicated processing
 * region (br1, de1, jp1, sg1, us2) process in US1" (Twilio docs, Global Infrastructure → Legacy regions, read).
 */
export const TWILIO_ACCOUNT_REGIONS = ["us1", "ie1", "au1"] as const;
export type TwilioAccountRegion = typeof TWILIO_ACCOUNT_REGIONS[number];
export const TWILIO_SDK_EDGES = ["ashburn", "dublin", "frankfurt", "singapore", "sydney", "tokyo", "sao-paulo", "umatilla", "roaming"] as const;

const schema = z
  .object({
    NODE_ENV: z.string().optional(),
    DATABASE_URL: z.string().url(),
    ...appSecretShape,
    BASE_URL: z.string().url(),
    ORG_NAME: z.string().min(1),
    // 9N: loopback is a transport boundary, not authentication. An absent
    // secret refuses the worker/listener and every RPC; the port enables nothing.
    CAPE_ENGINE_SECRET: z.string().min(32).optional(),
    CAPE_ENGINE_PORT: z.coerce.number().int().min(1024).max(65535).default(3319),
    // Review F2 I1: set (compose: /run/cape/engine.sock on a volume app and engine share), the engine listens on this
    // Unix socket instead of 127.0.0.1:CAPE_ENGINE_PORT and the app calls it there. File mode 0600 under Cape's uid,
    // plus the secret above, is the boundary. Unset (the spike, the tests): loopback TCP as before.
    CAPE_ENGINE_SOCKET: z.string().regex(/^\/[^\0]*$/, "an absolute path").max(100).optional(),
    // Stage 11 P0e (D36): set, the PASSWORD first boot (`/setup`, `POST /api/auth/setup`) needs `?token=` to match, so
    // the first visitor of a fresh instance cannot make themselves its admin. That first boot is the one an install
    // without Codefox sign-in has; with it, the first admin is SEED_OWNER_EMAIL's sign-in and this opens nothing
    // (`@codefox/shared/auth/first-owner`). Remove it once the first admin exists.
    CAPE_SETUP_TOKEN: z.string().min(16).optional(),
    // The first admin of a fresh install: whoever signs in with Codefox as this address while Cape has no user yet.
    // Their sign-in also makes the tenant, client and queue, as the password first boot does (`lib/auth/sso.ts`).
    ...firstOwnerShape,
    // OB-7: each Next process accepts exactly one webhook class. `all` is the
    // M0 single-process mode — one box, no traffic to isolate yet — and it is
    // an explicit value so a deployment still has to say it, not fall into it.
    CAPE_WEBHOOK_POOL: z.enum(["instructions", "callbacks", "all"]).optional(),
    // The agent console's own origin, when it is not BASE_URL. BASE_URL is the
    // origin Twilio signs against (public), while the console needs HTTPS for
    // the microphone and may sit on a private one (M0: a tailnet-only serve).
    // Unset means the console lives on BASE_URL.
    CAPE_CONSOLE_ORIGIN: z.string().url().optional(),
    // DEPRECATED (0079): E4's experiment switch, which once gated all conversation recording. Profile B
    // now has G4's evidence on both drivers and a call is recorded iff the recording policy says so (Settings →
    // Recording). Read only so the engine can say at boot that it does nothing; `deploy/preflight.sh` still refuses
    // it on a production box, as a sign the spike's .env was copied there.
    CAPE_M0_RECORDING_EXPERIMENT: z.string().optional(),
    // TEST-ONLY. Shortens MW-1's 120 s max wait so the harness's `timeout`
    // scenario need not hold a real call for two minutes. Every visit records
    // `max_wait_source = 'test-only-override'` while it is set; never set it on
    // a line that takes real callers.
    CAPE_TEST_ONLY_MAX_WAIT_SECONDS: z.coerce.number().int().min(10).max(600).optional(),
    // Plan 03 P1: outbound calls (the dial pad). Unset = refused (`outbound_off`): an instance places no call until
    // it says so.
    // `1` is what Admin's switch for it writes (Server › Products › Cape); `on` is the older spelling, read the same.
    CAPE_OUTBOUND: z.enum(["on", "1"]).optional(),
    // TEST-ONLY, the spike's real-call harness: the one number of ours the lawful-call admission lets an outbound
    // call reach (rules 2 and 3), so the harness can call itself. Every admission it passes says so. Never set it on
    // an instance that takes real calls.
    CAPE_TEST_ONLY_SELF_DIAL_E164: z.string().regex(/^\+[1-9]\d{6,14}$/).optional(),
    // Plan 03 P3, the founder's D9: an operator-allowed, logged override of the consent evidence rule for
    // the instance owner's own B2B sales calls, switched in Settings → Calling. SA calling hours and do-not-call still
    // apply. Unset (every customer instance) = the setting cannot be switched on and is never honoured: a sales call needs
    // consent or an existing customer the registry has cleared. Set it only on Codefox's own instance.
    CAPE_OWN_B2B_SALES: z.enum(["allowed"]).optional(),
    // TEST-ONLY, the spike's real-call harness (stage 5c): consult a colleague before a real call has proven that a
    // caller on participant hold is cut off from the room (`VoiceDriver.isolatesHeldMember`, no evidenceRef yet on
    // Telnyx). The worker refuses to start with it in production; never set it on a line that takes real callers.
    CAPE_TEST_ONLY_ASSUME_HELD_ISOLATION: z.enum(["1"]).optional(),
    // TEST-ONLY, the spike's real-call harness (stage 5f): consult an allowlisted OUTSIDE number on a driver whose own
    // real run (`warm-external`) is not its `VoiceDriver.consultsExternal` evidenceRef (both drivers have one since).
    // The worker refuses to start with it in production; never set it on a line that takes real callers.
    CAPE_TEST_ONLY_ASSUME_EXTERNAL_CONSULT: z.enum(["1"]).optional(),
    // TEST-ONLY, the spike's real-call harness (stage 5d): Pause recording before a real call has proven what a pause
    // does on Telnyx (`VoiceDriver.recordingPause`, no evidenceRef yet), and a short pause limit for `record-pause-limit`.
    // The worker refuses to start with either in production; never set them on a line that takes real callers.
    CAPE_TEST_ONLY_ASSUME_RECORDING_PAUSE: z.enum(["1"]).optional(),
    CAPE_TEST_ONLY_PAUSE_LIMIT_SECONDS: z.coerce.number().int().min(1).max(900).optional(),
    // TEST-ONLY, the spike's real-call harness (stage 5e): listen, whisper and barge before each mode's real-call
    // hear-matrix has proven it (`VoiceDriver.supervises`, all "unknown" on both drivers until each mode's run).
    // The worker refuses to start with it in production; never set it on a line that takes real callers.
    CAPE_TEST_ONLY_ASSUME_SUPERVISION: z.enum(["1"]).optional(),
    // TEST-ONLY, the spike's real-call harness (Twilio parity): place outbound calls on a driver whose
    // outbound calls no real call has proven yet (`VoiceDriver.placesOutboundCalls`, false on Twilio until its first run).
    // `CAPE_OUTBOUND=on` is still needed. The worker refuses to start with it in production.
    CAPE_TEST_ONLY_ASSUME_OUTBOUND: z.enum(["1"]).optional(),
    // `00` §2.4 / VM-1: how far back the outage-voicemail recovery looks for
    // `<Record>` recordings on our numbers' calls. Bounded, not a full history.
    CAPE_OUTAGE_LOOKBACK_HOURS: z.coerce.number().int().min(1).max(168).default(24),
    // Telnyx slice 7, DR §6 question 8 — the FOUNDER'S RULING:
    // the provider's copy of a recording is deleted once ours is imported and
    // verified, except under legal hold (`lib/recording/provider-copy.ts`).
    // Unset is that ruling: `after-import` wherever the driver can delete
    // (Telnyx, and Twilio since Twilio parity). `off` turns it off — the provider
    // then keeps every recording for its own default time, beyond our own
    // retention. An explicit `after-import` on a driver that cannot delete
    // refuses to start the worker.
    CAPE_PROVIDER_RECORDING_DELETE: z.enum(["off", "after-import"]).optional(),
    ...emailShape,
    /** Test seam: when set, the `none` backend appends each suppressed message to <dir>/mailbox.jsonl. */
    EMAIL_FILE_DIR: z.string().optional(),
    STORAGE_DIR: z.string().default("./data"),
    // The suite bug-report button. Unset → the rail draws no button at all;
    // Pulse's origin comes from PULSE_ORIGIN / CODEFOX_APEX rather than a
    // second variable naming the same host. See `@codefox/shared/env`.
    ...bugIntakeShape,
    /**
     * Which voice driver this instance runs (DR §4.4): one per instance,
     * `twilio` unless set. `telnyx` (slice 2) needs its whole credential set
     * plus `TELNYX_ACCOUNT_SID`. Each driver keeps its own credential
     * variables below, all-or-none.
     */
    CAPE_VOICE_DRIVER: voiceDriverSchema,
    /**
     * The Twilio driver (`05` v3 §2, D7). Four values, and the split between
     * them is the point:
     *
     *  - the **API key pair** is what the command executor sends with. It is a
     *    restricted key on a per-environment subaccount, so a leaked deploy
     *    cannot reach another environment's calls;
     *  - the **auth token** is the webhook *verifier* only. It is the account's
     *    root credential and signs nothing we send; it exists here because
     *    `X-Twilio-Signature` is computed from it and there is no other way to
     *    validate an inbound request.
     *
     * All four or none: a driver holding three of them cannot both originate
     * and verify, and half-configured would fail at the first real call rather
     * than at boot. Unset ⇒ **no driver is configured**, which is the refusing
     * default `06` r2 EXP-1 asks for: the product answers health checks, signs
     * nobody in to a softphone, and originates nothing.
     */
    TWILIO_ACCOUNT_SID: z.string().startsWith("AC").optional(),
    TWILIO_AUTH_TOKEN: z.string().min(1).optional(),
    TWILIO_API_KEY_SID: z.string().startsWith("SK").optional(),
    TWILIO_API_KEY_SECRET: z.string().min(1).optional(),
    /**
     * The TwiML Application the browser softphone's access tokens are scoped
     * to (`05` v3 §6). Separate from the pair above because it is a routing
     * fact, not a credential: it names the voice URL an outbound SDK call
     * reaches. Unset ⇒ no softphone: the engine serves no agent action and an
     * agent's console is told `softphone_unconfigured` (no call can be answered).
     */
    TWILIO_TWIML_APP_SID: z.string().startsWith("AP").optional(),
    /**
     * The console pre-flight's own TwiML Application (`03` §1.2): its voice
     * URL is `/api/voice/preflight`, which answers `<Echo/>` for the SDK's
     * PreflightTest. Kept apart from the join App so a pre-flight token can
     * never reach the join path. Unset ⇒ no pre-flight token can be minted
     * (`preflight_unavailable`), and the console runs the check before every
     * Go available — so no agent can go available. The console says why.
     */
    TWILIO_PREFLIGHT_APP_SID: z.string().startsWith("AP").optional(),
    /**
     * Where Twilio mixes each call's conference: `<Conference region>` and the
     * participant create's `Region` (`lib/driver/twilio/conference.ts`). Unset,
     * Twilio's own automatic choice rather than one we quietly made. It moves
     * the media only: the account and its REST calls follow CAPE_TWILIO_REGION.
     */
    CAPE_TWILIO_CONFERENCE_REGION: z.enum(TWILIO_CONFERENCE_REGIONS).optional(),
    /**
     * The region the Twilio account is homed in: every REST call, the recording download and the
     * softphone's token go to it (`lib/driver/twilio/rest-client.ts`). Unset is us1, api.twilio.com, as before. Twilio's
     * API keys and auth token are per region, so the four keys above must be the ones made in this region.
     */
    CAPE_TWILIO_REGION: z.enum(TWILIO_ACCOUNT_REGIONS).optional(),
    /**
     * The edge agents' browsers reach Twilio through (the Voice SDK Device's
     * `edge`, on the softphone's token). Unset, the SDK's own default
     * (`roaming`, Twilio's nearest). The `-ix` Interconnect edges are not
     * accepted until an instance has an Interconnect.
     */
    CAPE_TWILIO_SDK_EDGE: z.enum(TWILIO_SDK_EDGES).optional(),
    /**
     * Refused. Cape read these as the mixing region and the
     * browser edge, but the twilio library reads the same two names from the
     * process environment and rewrites every REST host to
     * `api.<edge>.<region>.twilio.com`: production set ie1 + dublin and every
     * engine call went to the IE1 API with a US1 key ("The authorization with
     * Key failed"). Refused rather than renamed, so no install keeps either
     * name in its environment where the library can see it. Every client Cape
     * builds names its region and edge itself (`lib/driver/twilio/rest-client.ts`;
     * the account's region is CAPE_TWILIO_REGION).
     */
    TWILIO_REGION: z.never({ message: "TWILIO_REGION is no longer accepted (20 Oct 2026): the twilio library reads it too and moves every REST call to that region's API, where a US1 key fails; unset it, and set CAPE_TWILIO_CONFERENCE_REGION for where conferences are mixed" }).optional(),
    TWILIO_EDGE: z.never({ message: "TWILIO_EDGE is no longer accepted (20 Oct 2026): the twilio library reads it too and moves every REST call to that edge; unset it, and set CAPE_TWILIO_SDK_EDGE for the softphone's browser edge" }).optional(),
    /**
     * E8/E9 only (`scripts/experiments/crash.ts`): the executor's REST calls go
     * to a local fake provider instead of api.twilio.com. Never set in a
     * deployment — refused under NODE_ENV=production and for any non-loopback
     * origin, so it cannot redirect real credentials anywhere.
     */
    CAPE_TWILIO_API_BASE: z.string().url().optional(),
    /**
     * The Telnyx driver (DR §5 slice 1: webhook intake only). All four or
     * none, like the Twilio set:
     *
     *  - the **API key** is what a Telnyx executor would send with (slice 2+;
     *    unused by intake);
     *  - the **public key** verifies `telnyx-signature-ed25519`. It is the
     *    account's Ed25519 public key (Mission Control → Keys & Credentials →
     *    Public Key), 32 raw bytes in base64 — public, so unlike Twilio's auth
     *    token the verifier holds no secret;
     *  - the **TeXML application id** is the instance's own app: a signature
     *    proves the account, and one account may serve several environments,
     *    so a callback is ours only when its `ConnectionId` names this app;
     *  - the **connection id** is the credential connection the WebRTC
     *    softphone registers on (slice 3).
     *
     * Unset ⇒ every `/api/voice/telnyx/*` route refuses (403), and nothing of
     * the Twilio driver changes. Set, they verify and persist; the engine
     * runs on Telnyx only with `CAPE_VOICE_DRIVER=telnyx` (slice 2), which
     * also needs `TELNYX_ACCOUNT_SID` below.
     *
     * Stage 6 B1: these are one of two sources, never merged. Any `TELNYX_*`
     * here and the environment is the whole source (Settings → Provider is
     * read-only); none, and the account an admin saved in Settings → Provider is
     * (`lib/config/provider.ts` — read through it, never these directly).
     */
    TELNYX_API_KEY: z.string().min(1).optional(),
    TELNYX_PUBLIC_KEY: z.string().refine(v => ed25519PublicKey(v) !== null,
      "TELNYX_PUBLIC_KEY must be the account's Ed25519 public key: 32 bytes, base64").optional(),
    TELNYX_TEXML_APP_ID: z.string().min(1).optional(),
    TELNYX_CONNECTION_ID: z.string().min(1).optional(),
    /**
     * The voice every TeXML `<Say>` speaks in (founder: the
     * default Telnyx voice sounds robotic). Telnyx's provider-prefixed form:
     * `Polly.<Voice>-Neural`, `Telnyx.<Model>.<Voice>`, … — see
     * `lib/driver/telnyx/voice.ts` for the default. Not a secret.
     */
    CAPE_TELNYX_VOICE: z.string().regex(/^(man|woman|alice|[A-Za-z]+(\.[A-Za-z0-9_-]+){1,3})$/,
      "CAPE_TELNYX_VOICE must be a TeXML <Say> voice such as Polly.Ayanda-Neural").optional(),
    /**
     * 0078: the voice every TwiML `<Say>` speaks in when the carrier reads a prompt's words (no AI or uploaded
     * audio). Unset is `Polly.Ayanda-Neural` with `language="en-ZA"`, as on Telnyx; a voice here is sent alone; `default`
     * sends no voice attribute (Twilio's Console default) — `lib/driver/twilio/voice.ts`. Not a secret.
     */
    CAPE_TWILIO_VOICE: z.string().regex(/^(default|man|woman|alice|[A-Za-z]+(\.[A-Za-z0-9_-]+){1,3})$/,
      "CAPE_TWILIO_VOICE must be a TwiML <Say> voice such as Polly.Ayanda-Neural, or default").optional(),
    /**
     * Refused. It named a Telnyx Media Storage document as the
     * hold's `HoldUrl` (`https://api.telnyx.com/v2/media/<name>`), which is
     * the authenticated Media API, not a document Telnyx's TeXML fetcher can
     * read: every real hold with it set played Telnyx's error prompt and then
     * silence (`lib/driver/telnyx/hold-audio.ts`). Refused rather than
     * ignored, so an instance that set it learns its holds are Cape-hosted.
     */
    CAPE_TELNYX_HOLD_MEDIA: z.never({ message: "CAPE_TELNYX_HOLD_MEDIA is no longer accepted: a Telnyx Media Storage URL is not a HoldUrl Telnyx can fetch (7 Oct 2026); unset it; holds use Cape's /api/voice/telnyx/hold-music" }).optional(),
    /**
     * Slice 2: the Telnyx account id — the `AccountSid` (a UUID, the user id)
     * every TeXML delivery carries and every TeXML REST path names. It is the
     * `providerScope` the engine binds under, so an instance that runs on
     * Telnyx (`CAPE_VOICE_DRIVER=telnyx`) needs it; intake alone does not.
     * Not a secret. `scripts/telnyx-setup.ts` checks it against the API.
     */
    TELNYX_ACCOUNT_SID: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      "TELNYX_ACCOUNT_SID must be the account's id: a lowercase UUID").optional(),
    /**
     * Tests only (slice 2): the Telnyx REST calls go to a local fake instead of
     * api.telnyx.com. Refused under NODE_ENV=production and for any
     * non-loopback origin, like CAPE_TWILIO_API_BASE, so it cannot send the API
     * key anywhere else.
     */
    CAPE_TELNYX_API_BASE: z.string().url().optional(),
    /**
     * The access feed's pair (`CODEFOX_AUTH_ORIGIN`, `CODEFOX_AUTH_FEED_SECRET`) is also Cape's link to the Codefox
     * Admin AI gateway, as in Fennec (`features.llmGateway`): with both set, Cape can reach it (`lib/ai/gateway.ts`
     * `gatewayOn`), and all of Cape's AI — transcripts, summaries and the AI voice for prompts — goes through it
     * (product owner: "everything is done in Admin"). Admin chooses the models, holds the vendor keys,
     * prices every request and sets Cape's limits. Reachable is not on: nothing about a call is sent until an admin
     * switches it on in Settings → AI (`ai_policies`, no row = off), and a prompt is voiced only when an operator saves it
     * with the AI voice. Unset: AI is off ("one LLM gateway only": there is no own-key path).
     * The separate switch `CAPE_LLM_GATEWAY`, the old vendor keys (GROQ_API_KEY, ELEVENLABS_API_KEY) and the standalone
     * AI keys (`RETIRED_AI_KEYS`: AI_API_KEY, ANTHROPIC_API_KEY, AI_MODEL_*, AI_TRANSCRIBE_*, AI_SPEAK_*...) are retired
     * (`@codefox/shared/env` retired.ts): a line left in .env is read by nothing, and the engine names it at boot.
     */
    ...accessFeedShape,
    /**
     * Codefox Admin as the suite identity provider — the origin this app
     * redirects to for login (`/api/authorize`) and redeems its code at
     * (`/api/token`). Set = the login page offers "Continue with Codefox"
     * (`app/api/auth/codefox/*`) beside the password form; unset = password
     * only, which is also the rollback. Cape never had a direct-Google sign-in.
     *
     * Deliberately DISTINCT from `CODEFOX_AUTH_ORIGIN`: that is the access-feed
     * link (entitlements), this is login.
     */
    CODEFOX_AUTH_ISSUER: z.string().url().optional(),
    /**
     * Who manages Cape's people (`@codefox/shared/access` people-master). Blank or `cape`: Settings → People, exactly as
     * before. `admin`: Codefox Admin is the master. The role it grants becomes the person's Cape role at each Codefox
     * sign-in and on the engine's periodic fold, a person Cape deactivated is switched back on by a grant given since,
     * and Cape's own invite, role and deactivate doors (the screen, the routes and so the MCP tools) refuse, naming
     * Admin's People page (`lib/admin/people-from-admin.ts`). Needs CODEFOX_AUTH_ISSUER, the feed pair and
     * ACCESS_ENFORCEMENT=enforce, or the boot refuses.
     */
    ...peopleManagedByShape("cape"),
    /** Comma-separated Workspace domains permitted to sign in with Google. */
    // Names this organisation to Fennec and Pulse (Cape has no Google sign-in).
    // `foxden init` sets it to the admin's own domain; unset is an empty list,
    // never codefox.ai (its old default) and never a refusal.
    ...optionalSignInDomainsShape,
    /**
     * The backup scripts' off-box target (deploy/backup.sh). The app never
     * touches it — it is declared here only so /api/healthz can answer
     * `backup.offbox` honestly (absent ⇒ false).
     */
    BACKUP_RCLONE_REMOTE: z.string().optional(),
    /**
     * Stage 9, the Fennec link: Cape sends each call to Fennec, asks it who is on a number, and serves Fennec the
     * recording when someone presses play there. One secret per pair (Fennec holds the same value); unset, nothing is
     * sent, looked up or served — and set, each client still has to be switched on in Settings → Fennec.
     * `FENNEC_ORIGIN` usually resolves from CODEFOX_APEX (crm.<apex>).
     */
    ...capeFennecShape,
    FENNEC_ORIGIN: z.string().url().optional(),
    /**
     * H14, the Library pair: Vulpes Library reads the notes of a customer call Cape told the suite had ended
     * (`/api/suite/library/calls`, `@codefox/shared/contracts/library-cape.ts`), to file them in the client's space. One
     * secret per pair (Library holds the same value; `foxden link set` writes both); unset, the door answers nothing.
     */
    ...libraryCapeShape,
    /**
     * Build provenance: the commit this image was built from, stamped in by CI
     * (`--build-arg GIT_SHA`, see the Dockerfile + cape-deploy.yml) and
     * surfaced by /api/healthz as `version` so the foxden CLI can answer
     * "which version is live". Absent on a local/dev run ⇒ version:null.
     */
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
    // Stage 6 B1: with no TELNYX_* at all, the account is the one saved in Settings → Provider (`lib/config/provider.ts`);
    // with any, the environment is the whole source and must be complete — the two are never merged.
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
    // Review M11 (security): Cape signs requests to these and trusts what comes back. In production they are https,
    // unless they are this box's own loopback (the spike reaches Admin that way).
    for (const key of ["FENNEC_ORIGIN", "CODEFOX_AUTH_ORIGIN"] as const) {
      const origin = v[key];
      if (v.NODE_ENV === "production" && origin && new URL(origin).protocol !== "https:" &&
          !["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname))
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
  // Blank means unset (compose passes optionals through as `${VAR:-}`), and any
  // suite origin this deployment did not name individually resolves from
  // CODEFOX_APEX. Both shared with every other product — @codefox/shared/env.
  return schema.parse(withSuiteOrigins(stripBlanks(raw)));
}

let cached: Env | undefined;
export function env(): Env {
  return (cached ??= parseEnv(process.env));
}

/**
 * The Twilio driver's credentials, or `null` when this instance has none.
 *
 * `null` is a working state, not an error: it is the state a fresh install and
 * every unit test are in, and the state the product must refuse to originate
 * from rather than guess its way out of.
 */
export interface TwilioCredentials {
  accountSid: string;
  authToken: string;
  apiKeySid: string;
  apiKeySecret: string;
  /** The softphone's browser edge (`CAPE_TWILIO_SDK_EDGE`) — never a REST setting. */
  sdkEdge: string | null;
  /** Where conferences are mixed (`CAPE_TWILIO_CONFERENCE_REGION`) — never a REST setting. */
  conferenceRegion: string | null;
  /** The account's own region (`CAPE_TWILIO_REGION`, us1 unset): the REST host, the recording host and the token's. */
  region: TwilioAccountRegion;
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
  };
}

/** The Telnyx driver's configuration, or `null` when this instance has none (the same refusing default as Twilio's). */
export interface TelnyxCredentials {
  apiKey: string;
  publicKey: string;
  texmlAppId: string;
  connectionId: string;
}

/** Slice 2: the account the engine binds under and the REST API names; null when not configured (intake-only). */
export function telnyxAccountSid(e: Env = env()): string | null {
  return e.TELNYX_ACCOUNT_SID ?? null;
}

export function telnyxCredentials(e: Env = env()): TelnyxCredentials | null {
  if (!e.TELNYX_API_KEY || !e.TELNYX_PUBLIC_KEY || !e.TELNYX_TEXML_APP_ID || !e.TELNYX_CONNECTION_ID) return null;
  return { apiKey: e.TELNYX_API_KEY, publicKey: e.TELNYX_PUBLIC_KEY, texmlAppId: e.TELNYX_TEXML_APP_ID, connectionId: e.TELNYX_CONNECTION_ID };
}

/**
 * The suite-IdP login config, or `null` when this instance signs in directly.
 *
 * The derivation is `codefoxConfigFromEnv` (`@codefox/shared/auth/codefox-client`):
 * `redirectUri` is derived from configuration (never a request `Host`), because it
 * is sent to admin's `/api/authorize` and must exactly match the URI registered on
 * the `cape` client there. The operator origin passed as its one option is
 * `CAPE_CONSOLE_ORIGIN` when the console has its own, else `BASE_URL` — that is
 * where the sign-in page set the state cookie the callback reads back, and where
 * the session must land.
 */
export function codefoxAuthConfig(
  e: Env = env(),
): { issuer: string; clientId: string; redirectUri: string } | null {
  return codefoxConfigFromEnv("cape", e, { operatorOrigin: e.CAPE_CONSOLE_ORIGIN });
}

/**
 * Codefox Admin's People page while it manages Cape's people (`PEOPLE_MANAGED_BY=admin`), or `null` while Cape does.
 * The boot refuses `admin` without the issuer and Admin's origin, so the page always resolves then.
 */
export function peopleAdminUrl(e: Env = env()): string | null {
  if (e.PEOPLE_MANAGED_BY !== "admin") return null;
  return centralDirectory({ CODEFOX_AUTH_ISSUER: e.CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: e.CODEFOX_AUTH_ORIGIN })?.adminUrl ?? null;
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
  return sharedAllowedEmailDomains(e.ALLOWED_EMAIL_DOMAINS ?? "");
}
