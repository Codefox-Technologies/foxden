import { relayRedirectUri } from "@codefox/shared/integrations/relay.ts";
import { z } from "zod/v3";
import { configuredTimeZone, resolveTimeZone } from "@/common/time-zone";
import {
  FALLBACK_PHONE_REGION,
  configuredPhoneRegion,
  PHONE_REGIONS,
  type PhoneRegion,
  type PhoneRegionCode,
} from "@/common/phone-regions";
import {
  accessFeedShape,
  allowedEmailDomains as sharedAllowedEmailDomains,
  appSecretShape,
  bugIntakeDestination,
  bugIntakeShape,
  capeFennecShape,
  culpeoFennecShape,
  entraCredentials,
  entraOAuthShape,
  firstOwnerShape,
  googleOAuthConfigured,
  googleOAuthShape,
  libraryFennecShape,
  mcpAllowedHosts,
  mcpAuditShape,
  peopleManagedByShape,
  resendShape,
  optionalSignInDomainsShape,
  stripBlanks,
  withSuiteOrigins,
} from "@codefox/shared/env";
import { applyRetiredKeys } from "@codefox/shared/env/retired";
import { playgroundIssues } from "./playground";
import { describeAiState, resolveAiMode, type AiMode, type AiUse } from "@codefox/shared/ai/mode.ts";
import { NON_PROVISIONABLE_DOMAINS } from "@codefox/shared/tenancy";
import { centralDirectory, peopleFromAdminIssues, type CentralDirectory } from "@codefox/shared/access";
import { isEntraTenantId } from "@codefox/shared/directory";
import type { EntraConfig } from "@codefox/shared/auth/entra.ts";
import { codefoxConfigFromEnv } from "@codefox/shared/auth/codefox-client.ts";
import { microsoftConnectConfig } from "@codefox/shared/integrations/config";

/**
 * Fail-closed typed env parsing (house convention).
 *
 * Required vars crash the process at first access with a readable error.
 * Optional feature groups (Resend, web-push, capture webhooks) degrade:
 * the feature reports itself disabled instead of the app crashing.
 *
 * Parsing is lazy so `next build` succeeds without production secrets.
 */

/**
 * The parts of Fennec an instance can switch off at install time.
 *
 * Dorian's ask, from the 9 September standup: a modular CRM configured at setup
 * through the CLI wizard, env vars or a config file — "fine with switchable
 * pieces, but no super bloated CRM like most on the market". A self-hoster who
 * does not do outbound sequences, does not run a partner programme and has no
 * product catalogue should not be shown three sections they will never open.
 *
 * What this deliberately is NOT: a plugin loader, an extension-aware migration
 * runner, or a per-instance module flag living in the database. The Acme
 * build plan rules all three out by name, and `modules/settings/registry.ts`
 * says so in its own header. This is a list of names in an env var, read by the
 * places that already decide what to render — the same shape as the twenty-odd
 * `features.*` predicates below, which have gated optional integrations since
 * long before this existed.
 *
 * **Only genuinely optional pieces are listed.** Leads, deals, contacts,
 * companies, tasks and reports are not switchable, because a CRM without them
 * is not a CRM with fewer features, it is a different product. A flag whose
 * "off" state produces something nobody would ship is a flag that only exists
 * to be wrong.
 *
 * The polarity is "everything on, name what you turn off". An allow-list would
 * mean every existing deployment loses a module the day a new one is added,
 * and an upgrade that silently removes features is worse than a verbose env
 * file.
 */
export const OPTIONAL_MODULES = [
  /** `/acquisition` — the LinkedIn public-job prospecting engine and its campaigns. */
  "acquisition",
  /** `/partners`, `/partner-leads` and the partner portal — the referral programme. */
  "partners",
  /** `/sequences` — multi-step outbound email. */
  "sequences",
  /** `/settings/catalogue` — products, price lists and bundles. Quotes keep
   *  working with free-typed lines; what goes is the managed catalogue. */
  "catalogue",
  /** `/deals/win-back` — the dormant-deal working queue. */
  "winBack",
  /** The Claude predictive layer (deal health, forecasts, narratives): the
   *  five AI panels on `/dashboard`, the predictions behind them and the
   *  nightly narrative. The costly one, and the one a self-hoster with no LLM
   *  gateway has least use for — which is why the dashboard itself is CORE and
   *  this gates the panels rather than the route. It is the only optional
   *  module that refuses no path. */
  "insights",
  /** The CRM Copilot: the assistant panel on every page and `/api/copilot`.
   *  It reads and writes only through the MCP tools, as the person using it,
   *  and answers only where the LLM gateway is configured. Admins can also
   *  switch it off at runtime (the `copilot` setting). */
  "copilot",
  /** Documents and decisions on a client's record: the Profile, Documents and
   *  Decisions cards on company and deal pages, their upload and download
   *  routes (`/api/client-documents`) and their MCP tools. On by
   *  default: it is internal, and nothing in it reaches a client by itself. */
  "documents",
] as const;

export type OptionalModule = (typeof OPTIONAL_MODULES)[number];

/**
 * The AI services Fennec uses, all through Codefox Admin's gateway: chat
 * (insights, predictions and call signals on the `fast` tier, the copilot and
 * the paper subject on `best`) and call speech-to-text.
 */
export const AI_CHAT = { service: "chat" } as const satisfies AiUse;
export const AI_TRANSCRIBE = { service: "transcribe" } as const satisfies AiUse;

/** Fennec's "Codefox Admin connected" gate — `features.llmGateway()`, over any env shape. */
function adminConnected(e: { CODEFOX_AUTH_ORIGIN?: string; CODEFOX_AUTH_FEED_SECRET?: string }): boolean {
  return Boolean(e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET);
}

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),

  DATABASE_URL: z.string().url({ message: "DATABASE_URL must be a valid postgres:// URL" }),
  ...appSecretShape,
  APP_ORIGIN: z.string().url().default("http://localhost:3000"),

  // Optional: outbound email, through Resend, else SMTP (INT-04, modules/messaging/transport.ts)
  ...resendShape,
  SMTP_URL: z.string().url().optional(),
  // The box's sender address (`foxden email set --from`), for a brand with no sender of its own (`fallbackSenderEmail`).
  EMAIL_FROM: z.string().optional(),

  // Optional: web push
  VAPID_PUBLIC_KEY: z.string().min(1).optional(),
  VAPID_PRIVATE_KEY: z.string().min(1).optional(),
  // Who a push service writes to about this sender. Unset, `vapidSubject`
  // works one out from the apex or APP_ORIGIN.
  VAPID_SUBJECT: z.string().min(1).optional(),

  // Optional: inbound capture webhook secrets (independent per source)
  WEBSITE_WEBHOOK_SECRET: z.string().min(16).optional(),
  ARCTIC_WEBHOOK_SECRET: z.string().min(16).optional(),
  /**
   * The one secret Fennec shares with Corsac Sign. It authenticates inbound
   * `document.completed` events AND signs Fennec's outbound file fetches back
   * to Corsac — the same credential in both directions, because two products
   * that exchange events already trust each other exactly that much and a
   * second secret per direction is a second thing to rotate.
   */
  CORSAC_WEBHOOK_SECRET: z.string().min(16).optional(),
  /**
   * The secret Corsac issued when somebody registered Fennec's
   * `/api/webhooks/corsac/activity` endpoint on Corsac's public webhook system
   * (play 15): it signs `recipient.viewed`, the moment a signer first opens a
   * document, and `recipient.signed`, each signature (FNC-116).
   *
   * Not the pair secret above, deliberately. That one is configuration on both
   * sides; this one is minted by Corsac (`whsec_…`, shown once) and revoked by
   * disabling one endpoint — two trust relationships, two rotations. Unset = the
   * whole feature is dark: the route answers 503 and nothing else changes.
   */
  CORSAC_ACTIVITY_WEBHOOK_SECRET: z.string().min(16).optional(),
  /**
   * Corsac's origin — the **pin** every file fetch is checked against.
   *
   * A `FileRef` carries its own absolute `href` and that href arrives on an
   * inbound webhook, so fetching it unchecked is an SSRF primitive: a
   * misconfigured or compromised peer points this server at any host it likes.
   * `fetchFile` refuses an `href` whose origin is not exactly this, and never
   * follows a redirect off it. Unset means file fetching is off.
   */
  CORSAC_ORIGIN: z.string().url().optional(),
  /**
   * A Corsac API key (`csk_…`, scope `full`) for Fennec's OUTBOUND calls: the
   * NDA and SOW drafts prepared when a deal reaches a stage, and the Send on
   * the deal page. Unset = that whole feature is dark — no task, no card, no
   * error on the qualify path.
   *
   * Corsac scopes every API call to the documents the key's CREATOR owns: a
   * template owned by anybody else is "not found", and every draft Fennec
   * creates belongs to that creator. So mint it as a dedicated Corsac service
   * account that owns the templates — not under whoever uploaded them, or the
   * day that person's access changes every draft in the pipeline changes hands
   * with it.
   */
  CORSAC_API_KEY: z.string().min(1).optional(),
  // Compatibility fallback for deployments provisioned before the rename.
  RECALL_WEBHOOK_SECRET: z.string().min(16).optional(),
  // CloudTalk Automations POST call events with this STATIC shared token in a
  // header (they don't HMAC-sign the body), so it's an auth token, not a
  // signing key. Unset = the endpoint 503s.
  CLOUDTALK_WEBHOOK_TOKEN: z.string().min(16).optional(),
  // The token being retired, accepted beside the current one only while
  // CloudTalk is switched over — a call refused in that gap is never stored, so
  // nothing could replay it. Unset it once a call has landed on the new token.
  // It never turns the endpoint on by itself.
  CLOUDTALK_WEBHOOK_TOKEN_PREVIOUS: z.string().min(16).optional(),
  // Optional: CloudTalk REST API key (Basic auth) — only used to fetch a call
  // transcript when its `transcript_url` requires auth (401/403). Unset = the
  // transcript fetcher does an authless GET only.
  CLOUDTALK_API_KEY_ID: z.string().min(1).optional(),
  CLOUDTALK_API_SECRET: z.string().min(1).optional(),

  // Optional: Lusha B2B contact enrichment. When set, the CRM can enrich a
  // lead/contact from Lusha's database (POST /v3/contacts/search-and-enrich)
  // to fill missing phone / email / job title / LinkedIn / company / location.
  // Each enriched contact costs Lusha credits (~7: email 1 + phone 5 +
  // company 1), so it's always an explicit user action, never automatic.
  // Unset = the feature is hidden and the enrich action is a no-op.
  LUSHA_API_KEY: z.string().min(1).optional(),

  // Optional: the Slack channel the outbound sales agents post in.
  // A bot token (channels:history, chat:write,
  // users:read; groups:history for a private channel) and the channel's id
  // (C…). Both set = their posts are readable over MCP and a person can send
  // the agents feedback on a lead from Fennec; either unset = neither.
  SLACK_BOT_TOKEN: z.string().min(1).optional(),
  OUTBOUND_SLACK_CHANNEL: z.string().min(1).optional(),
  // Where Slack's Web API answers. Only a test or a proxy changes it.
  SLACK_API_ORIGIN: z.string().url().default("https://slack.com"),

  // Optional: Google integration (Gmail import, Calendar, People photos).
  // GOOGLE_PROVIDER=mock serves deterministic sample data with no cloud
  // setup; =google uses the real APIs (requires the OAuth client vars);
  // =off hides the integration entirely.
  //
  // Unset, it is inferred — see `inferGoogleProvider`: "google" when the client
  // pair is set, "mock" only in development, otherwise "off". Never "mock" in
  // production: `features.google()` is true under `mock` and the import route
  // gates on exactly that, so a deployment that simply forgot the variable
  // wrote invented sample emails onto real contact timelines. Fabricated
  // correspondence is the worst thing this app can do. An explicit value wins.
  GOOGLE_PROVIDER: z.enum(["mock", "google", "off"]).optional(),
  // "true" keeps Google sign-in and drops the Workspace half: sign-in asks for
  // identity alone and nobody's mailbox or calendar is read — see
  // `features.googleSignInOnly`. A closed list, so a "yes" is a startup error
  // rather than a box that quietly goes on reading mail.
  GOOGLE_SIGNIN_ONLY: z.enum(["true", "false"]).default("false"),
  ...googleOAuthShape,
  // Workspace domains allowed to sign in — the shared shape, so every product
  // in the suite is configured identically. A Google account outside these
  // domains gets in only at an address the instance already knows (a member,
  // an invitation, the first owner), and public mail domains never count. The
  // optional form: an unset list is empty here, see `allowedEmailDomains`
  // (FNC-95).
  ...optionalSignInDomainsShape,
  // The first admin of a fresh install: the first sign-in with this address
  // becomes admin while the instance has no active admin (`findOrCreateSsoUser`).
  // `npm run db:seed` reads it too, off process.env. The shared shape since Cape,
  // Corsac and Pampas took the same rule: a blank line is unset,
  // and a value that is not an address is ignored with a warning rather than
  // refused, so a typo cannot stop a running instance from starting. The owner
  // then lands as a member, and correcting the line promotes them at their next
  // sign-in for as long as the instance still has no admin.
  ...firstOwnerShape,
  // Optional: service-account JSON (base64) with domain-wide delegation,
  // used by the team-wide engagement rollup worker job.
  GOOGLE_SA_KEY_BASE64: z.string().min(1).optional(),
  ENGAGEMENT_MAILBOXES: z.string().optional(),

  // Optional: Microsoft Entra ID sign-in (the Acme build plan's fourth
  // pre-cut item). A second provider beside Google. The shared shape;
  // `entraConfig()` below reports it unconfigured unless all three are set.
  ...entraOAuthShape,
  // Microsoft 365 mail and calendar (FNC-530): the same app registration as
  // the sign-in above, with its own delegated consent (Mail.Read, User.ReadBasic.All,
  // Calendars.Read) asked of each person who connects. `mock` serves the
  // Google mock's sample data, `off` hides it. Unset, it is inferred like
  // GOOGLE_PROVIDER (`inferMicrosoftProvider`): "microsoft" when the Entra
  // registration is complete, "mock" only in development, otherwise "off".
  MICROSOFT_PROVIDER: z.enum(["mock", "microsoft", "off"]).optional(),
  // The rollup's Outlook half also reads the mailboxes ENGAGEMENT_MAILBOXES names
  // as the app, with no person's consent: `microsoftApplicationMail`. A closed
  // list, so a "yes" is a startup error rather than a quiet off.
  MICROSOFT_APPLICATION_MAIL: z.enum(["true", "false"]).default("false"),

  // The dialling region a bare national phone number is read as — see
  // common/phone-regions.ts for the list and why NONE exists. Declared here so a
  // typo is a startup error; read by `phoneRegion()` off process.env so pure
  // modules and their unit tests can call it without an environment.
  // The IANA timezone the business day runs on (else the instance's own, UTC until an admin picks one). See
  // businessTimeZone() below for why this is stored-data configuration rather
  // than a display preference, and why it is read off process.env.
  // Optional modules this instance switches OFF, comma- or space-separated.
  // Blank (the default) means everything is on, so an existing deployment is
  // unaffected. An unrecognised name is a startup error rather than a silent
  // no-op — a typo in this list would otherwise look exactly like a module that
  // refused to turn off.
  DISABLED_MODULES: z
    .string()
    .optional()
    .refine(
      (raw) => {
        if (!raw) return true;
        const known = new Set<string>(OPTIONAL_MODULES);
        return raw
          .split(/[,\s]+/)
          .map((m) => m.trim())
          .filter(Boolean)
          .every((m) => known.has(m));
      },
      { message: `DISABLED_MODULES may only name: ${OPTIONAL_MODULES.join(", ")}` },
    ),

  BUSINESS_TIMEZONE: z
    .string()
    .min(1)
    .refine(
      (z) => {
        try {
          new Intl.DateTimeFormat("en-US", { timeZone: z });
          return true;
        } catch {
          return false;
        }
      },
      { message: "BUSINESS_TIMEZONE must be an IANA zone, e.g. Africa/Johannesburg" },
    )
    .optional(),
  // The days the business works, as weekday numbers (0 Sunday … 6 Saturday)
  // or names, e.g. "1,2,3,4,5" or "sun-thu" (Monday to Friday by default; Corwin,
  // Decision 8). Refused here so a typo is a startup error; read by
  // `businessWeek()` below, off process.env, for the same reason as the zone.
  BUSINESS_WEEK: z
    .string()
    .min(1)
    .refine((days) => parseBusinessWeek(days) !== null, {
      message: 'BUSINESS_WEEK must name the working days, e.g. "1,2,3,4,5" (0 is Sunday) or "sun,mon,tue,wed,thu"',
    })
    .optional(),
  // The working hours of the business day, on BUSINESS_TIMEZONE's clock
  // (09:00-18:00 by default). Refused here so a typo is a startup error; read
  // by `businessHours()` below, off process.env, for the same reason as the zone.
  BUSINESS_HOURS: z
    .string()
    .min(1)
    .refine((hours) => parseBusinessHours(hours) !== null, {
      message:
        'BUSINESS_HOURS must be "HH:MM-HH:MM" on a 24-hour clock with the start before the end, e.g. 09:00-18:00',
    })
    .optional(),
  // The public holidays the business closes on, comma- or space-separated
  // YYYY-MM-DD on BUSINESS_TIMEZONE's calendar (none by default). Refused here
  // so a typo is a startup error rather than a holiday that quietly counts as a
  // working day; read by `businessHolidays()` below, off process.env, for the
  // same reason as the hours. `.min(1)` comes before the refine, as above, so an
  // unset or blank value never reaches it and can never fail a boot.
  BUSINESS_HOLIDAYS: z
    .string()
    .min(1)
    .refine((dates) => parseHolidays(dates) !== null, {
      message: "BUSINESS_HOLIDAYS must be comma-separated YYYY-MM-DD dates that exist, e.g. 2026-12-25,2027-01-01",
    })
    .optional(),

  // The list comes from the table itself, so the schema and the regions cannot
  // drift apart.
  PHONE_REGION: z
    .enum(Object.keys(PHONE_REGIONS) as [PhoneRegionCode, ...PhoneRegionCode[]])
    .optional(),

  // MCP over HTTP (`npm run mcp:http`), the codefox gateway's backend. Auth is
  // the gateway's suite token (CODEFOX_AUTH_ISSUER), so there is no MCP secret
  // to configure here. The server listens on 3100 (`src/mcp/http.ts`).
  // MCP_ALLOWED_HOSTS (comma-separated) turns on DNS-rebinding protection; unset,
  // production infers it from the host of APP_ORIGIN and development leaves it
  // off. An explicit value wins.
  MCP_ALLOWED_HOSTS: z.string().min(1).optional(),

  // Optional: dedicated acquisition worker HMAC secret
  ACQUISITION_WORKER_SECRET: z.string().min(32).optional(),
  // Off by default: enable per-call transcript signal extraction (one Haiku call
  // per connected, transcribed call). Requires AI: Codefox Admin's gateway (`features.llm()`).
  CALL_SIGNAL_EXTRACTION: z.enum(["true", "false"]).default("false"),
  // Whether calls are transcribed (speech-to-text instead of CloudTalk's paid
  // transcript): Fennec's own switch. "true" turns it on; unset or "false" is
  // off, so no box starts sending call audio anywhere by upgrading.
  //
  // WHERE the audio goes is not this switch's: Codefox Admin's `transcribe`
  // tier (CODEFOX_AUTH_ORIGIN or CODEFOX_APEX, plus CODEFOX_AUTH_FEED_SECRET),
  // which chooses the model. Without Admin, calls are not transcribed (product
  // owner: one LLM gateway only). See
  // `features.callTranscriptionRoute`.
  CALL_TRANSCRIPTION: z.enum(["true", "false"]).optional(),

  /**
   * Optional: Codefox Auth, for the access-change feed.
   *
   * `CODEFOX_AUTH_ORIGIN` + `CODEFOX_AUTH_FEED_SECRET` let this app poll the
   * console's grant/revocation feed and enforce it. Unset means no polling and
   * no enforcement — which is exactly the state Fennec is in today, so leaving
   * them out changes nothing.
   */
  ...accessFeedShape,

  /**
   * Central sign-in: the origin of Codefox Admin as the assertion ISSUER
   * (`/api/authorize`, `/api/token`). Set = "Continue with Codefox" is the one
   * federated door: Fennec's own Google and Microsoft sign-in go dark (buttons
   * hidden, routes refusing — `signInDoors`), because Admin offers both and
   * checks the grant; the password form stays. Unset = the direct Google and
   * Microsoft sign-in, which stays as the rollback. Fennec's Google client is
   * NOT retired by this — it still carries the Gmail/Calendar integration scopes.
   *
   * Deliberately DISTINCT from `CODEFOX_AUTH_ORIGIN` (the access feed): that
   * is entitlements, this is login.
   */
  CODEFOX_AUTH_ISSUER: z.string().url().optional(),

  /**
   * Who manages Fennec's people (FNC-497). `fennec` (the default, and what a
   * blank line means): Settings → People invites, sets roles and deactivates,
   * as it always has. `admin`: Codefox Admin does all three — Fennec's own
   * controls are hidden and their actions refused, and the role Admin grants
   * becomes `users.role` at sign-in and on the worker's fold
   * (`modules/access/people-from-admin.ts`). `admin` needs Admin connected
   * end to end — sign-in (CODEFOX_AUTH_ISSUER), Admin's origin, the feed
   * secret and ACCESS_ENFORCEMENT=enforce — or nobody could be let in or
   * removed anywhere; half of that refuses at boot (below).
   */
  ...peopleManagedByShape("fennec"),

  /**
   * Fleet-wide MCP audit rail. When `ADMIN_ORIGIN` is set the outbox worker
   * flushes MCP call events to admin's `/api/mcp/events` and polls admin's
   * directive stream at `/api/mcp/directives`. Reuses `CODEFOX_AUTH_FEED_SECRET`
   * (the same per-app secret the access feed already signs with) — the trust
   * relationship is the same counterparty. Unset ⇒ the producer worker is idle
   * and the request path never asks admin anything, matching how every other
   * optional feature degrades. See modules/mcp-directives/service.ts.
   */
  ...mcpAuditShape,

  /**
   * Fennec → Pulse opportunity handoff. The outbox worker POSTs qualified and
   * signed events to Pulse's `/api/webhooks/fennec`. `PULSE_HANDOFF_URL` is Pulse's base origin (e.g.
   * https://pulse.codefox.ai); the secret must equal Pulse's
   * FENNEC_HANDOFF_SECRET. Unless both are set, nothing is queued and no handoff
   * stage is offered (`features.pulseHandoff`); an event queued before one was
   * removed fails closed and stays retryable until it dead-letters.
   */
  PULSE_HANDOFF_URL: z.string().url().optional(),
  PULSE_HANDOFF_SECRET: z.string().min(16).optional(),

  /**
   * The suite bug-report button in the sidebar. A second Pulse pairing beside
   * the handoff above, and deliberately not the same one: the handoff carries
   * customer pipeline into Discovery and this carries an engineer's screenshot
   * into triage, so one secret serving both would mean rotating the pipeline
   * bridge to fix a bug button. `PULSE_ORIGIN` is shared with the handoff
   * because a host is a host. Unset ⇒ the button is not drawn.
   */
  ...bugIntakeShape,

  /**
   * Cape Calls (stage 9): Cape posts every call here (`/api/webhooks/cape`),
   * asks who is on a number (`/api/integrations/cape/lookup`), and serves the
   * recording when someone presses play. One secret per pair, shared with Cape;
   * unset ⇒ the webhook and the lookup answer 503 and no contact shows "Call
   * with Cape". `CAPE_ORIGIN` usually resolves from `CODEFOX_APEX`
   * (calls.<apex>); it is the pin every recording fetch is checked against.
   */
  ...capeFennecShape,
  CAPE_ORIGIN: z.string().url().optional(),
  /**
   * "Call with Cape" (review F6 I-3): whether Cape is this instance's dialler.
   * Its own switch, off by default, because receiving Cape's calls and
   * replacing the call button are two decisions: with the link on and this
   * off, Cape's calls are logged beside CloudTalk's and every call button
   * stays CloudTalk's. On (with the link), the button hands numbers to Cape
   * and Cape's calls move leads. An apex never turns it on.
   * A switch in Admin (Server, Products, Fennec), which writes `1` and clears it to turn it off; `true` and `on` are
   * read as on too, and `false` (what an install wrote before the switch) as off.
   */
  CAPE_DIAL: z.enum(["1", "on", "true", "false"]).optional(),

  /**
   * Library (phase 2): with the
   * workspace's client documents set to Library (`client_documents_in`),
   * Fennec tells Library about its companies, so each client has its client
   * space, moves its documents in, and serves each version's file back to
   * Library alone (`/api/files/<versionId>`). One secret per pair, shared
   * with Library. `LIBRARY_ORIGIN` comes from the apex like every peer's (or
   * is named outright); without the secret the Library choice is greyed out
   * and nothing is sent.
   */
  ...libraryFennecShape,
  LIBRARY_ORIGIN: z.string().url().optional(),

  /**
   * Culpeo (FNC-550): Culpeo asks who a visitor is, by the email they gave
   * (`/api/integrations/culpeo/lookup`), and opens an inbound lead from a
   * conversation (`/api/integrations/culpeo/lead`). One secret per pair,
   * shared with Culpeo; Fennec only answers, so it needs no Culpeo origin.
   * Unset, both answer 503.
   */
  ...culpeoFennecShape,

  /**
   * The suite's PDF renderer (packages/renderer): the compose file's own
   * `renderer` service, so http://renderer:3482, reachable from the app alone
   * on the internal `render` network. Unset, the quote's Download PDF is not
   * drawn and its route answers 503; Print stays either way. Never filled
   * from an apex: the renderer is this box's own container, not a suite peer.
   */
  FENNEC_RENDERER_URL: z.string().url().optional(),

  /**
   * The apex every suite origin above falls back to — see `withSuiteOrigins`.
   * Unset (the default, and what production runs today) changes nothing: each
   * origin is then read only from its own variable.
   */
  CODEFOX_APEX: z.string().min(1).optional(),

  /**
   * The public playground (config/playground.ts): this install belongs to ONE
   * visitor, who is the only person it signs in, and it sets nothing that
   * reaches outward. Unset is every other install, exactly as before. `on`
   * refuses to boot without the visitor's workspace id and address, and
   * refuses every other key the schema reads that the playground has not
   * listed (`playgroundIssues`, run in `resolveEnv`). Only the playground's
   * own compose sets any of the three.
   */
  PLAYGROUND_MODE: z.enum(["on"]).optional(),
  /** The visitor's workspace id in Cloud's playground assertion (`pg_<cloud user id>`). */
  PLAYGROUND_VISITOR_ORG: z.string().min(1).optional(),
  /** The visitor's address: the install's only admin, and the only address mail may go to. */
  PLAYGROUND_VISITOR_EMAIL: z.string().min(1).optional(),
}).superRefine((v, ctx) => {
  // People managed in Admin with Admin only half connected: nobody could be
  // invited, changed or removed in either place. Refused, naming what is missing.
  const people = peopleFromAdminIssues(v);
  if (people) ctx.addIssue({ code: "custom", path: ["PEOPLE_MANAGED_BY"], message: people });
});

type ParsedEnv = z.infer<typeof envSchema>;

/**
 * Every key the schema reads, by name: what the deploy compose file must hand the app, the worker and the MCP
 * server (their environment allowlist).
 */
export const ENV_SCHEMA_KEYS: readonly string[] = Object.freeze(Object.keys(envSchema.innerType().shape));

/**
 * The parsed schema with its inferred switch resolved, minus the sign-in
 * domains (the shared optional shape, unset when the operator named none).
 * Leaving the key out makes reading it through `env()` a compile error;
 * `allowedEmailDomains()` is the one way to the list.
 */
export type Env = Omit<ParsedEnv, "GOOGLE_PROVIDER" | "MICROSOFT_PROVIDER" | "ALLOWED_EMAIL_DOMAINS"> & {
  GOOGLE_PROVIDER: "mock" | "google" | "off";
  MICROSOFT_PROVIDER: "mock" | "microsoft" | "off";
};

/**
 * Which Google provider an instance runs when `GOOGLE_PROVIDER` is unset.
 *
 * The client pair is what an operator sets to go live, so it decides. Sample
 * data is a development convenience only — see the schema comment for why an
 * unset production box must never fall into it.
 */
export function inferGoogleProvider(e: ParsedEnv): Env["GOOGLE_PROVIDER"] {
  if (e.GOOGLE_PROVIDER) return e.GOOGLE_PROVIDER;
  if (googleOAuthConfigured(e)) return "google";
  return e.NODE_ENV === "development" ? "mock" : "off";
}

/**
 * Which Microsoft 365 provider an instance runs when `MICROSOFT_PROVIDER` is
 * unset: the Google rule, with the Entra registration as the credential. Never
 * `mock` in production, for the reason `inferGoogleProvider` gives.
 */
export function inferMicrosoftProvider(e: ParsedEnv): Env["MICROSOFT_PROVIDER"] {
  if (e.MICROSOFT_PROVIDER) return e.MICROSOFT_PROVIDER;
  if (entraCredentials(e)) return "microsoft";
  return e.NODE_ENV === "development" ? "mock" : "off";
}

/**
 * Parse an environment and resolve what is inferred from it. Pure — `env()`
 * below is this over `process.env`, cached.
 */
export function resolveEnv(source: Record<string, string | undefined>): Env {
  // Empty strings mean "unset" — a blank RESEND_API_KEY= line in .env must
  // degrade the feature, not crash validation (`stripBlanks`). Then any suite
  // origin this deployment did not name individually is filled from
  // CODEFOX_APEX.
  const raw = withSuiteOrigins(stripBlanks(source));

  // Two peers Fennec knows under a local name: ADMIN_ORIGIN and
  // CODEFOX_AUTH_ORIGIN are the same host, and PULSE_HANDOFF_URL is Pulse's
  // origin. Filled ONLY when the operator opted into an apex — every one of
  // these variables gates a feature that is off while it is unset, so
  // defaulting them on a box that never asked for an apex would turn the MCP
  // audit rail on by upgrading, which is a deploy nobody consented to.
  if (raw.CODEFOX_APEX) {
    raw.ADMIN_ORIGIN ??= raw.CODEFOX_AUTH_ORIGIN;
    raw.PULSE_HANDOFF_URL ??= raw.PULSE_ORIGIN;
  }

  const parsed = envSchema.safeParse(raw);
  // The playground's rules read the whole environment, not the parsed schema: what they refuse is a key being set.
  const playground = playgroundIssues(raw, ENV_SCHEMA_KEYS);
  if (!parsed.success || playground.length > 0) {
    const issues = [
      ...(parsed.success ? [] : parsed.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`)),
      ...playground.map(([key, message]) => `  - ${key}: ${message}`),
    ].join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const e = parsed.data;
  return {
    ...e,
    GOOGLE_PROVIDER: inferGoogleProvider(e),
    MICROSOFT_PROVIDER: inferMicrosoftProvider(e),
    MCP_ALLOWED_HOSTS:
      e.MCP_ALLOWED_HOSTS ?? mcpAllowedHosts(e.APP_ORIGIN, e.NODE_ENV)?.join(","),
  };
}

/**
 * Where this deployment's bug reports go, or `null` when it is not wired.
 *
 * Read by the sidebar to decide whether to draw the button and by the relay
 * route to sign with. `null` rather than a default: a visible control that
 * 503s reads as broken rather than not-configured, which is the same reasoning
 * `suiteLinks` uses to omit a product with no origin.
 */
export function bugReportDestination(): { origin: string; secret: string } | null {
  return bugIntakeDestination(env() as unknown as Record<string, string | undefined>);
}

let cached: Env | null = null;

export function env(): Env {
  if (cached) return cached;
  // Keys the suite retired for Fennec are named once, at first read — names
  // only, never values — and a renamed one is carried to its new name.
  const { env: source, warnings } = applyRetiredKeys(process.env, "fennec");
  for (const warning of warnings) console.warn(`[env] ${warning}`);
  const resolved = resolveEnv(source);
  cached = resolved;
  // Every product states its AI mode in the suite's one wording, naming any
  // retired AI key still in .env (read by nothing): names only, never a value.
  const connected = adminConnected(resolved);
  for (const state of describeAiState(source, { connected, services: [AI_CHAT, AI_TRANSCRIBE] })) {
    console.info(`[env] AI ${state.words}`);
  }
  const transcription = transcriptionSwitchWarning(resolved.CALL_TRANSCRIPTION, connected);
  if (transcription) console.warn(`[env] ${transcription}`);
  return cached;
}

/**
 * Call transcription is on only with CALL_TRANSCRIPTION=true. Earlier
 *  an unset switch meant "on when the speech-to-text key is set"; that key
 * is retired, so a box that relied on it stops transcribing until the switch
 * is set (the same thing stopped every call being transcribed
 * for a day without a word). Said at boot whenever Admin is connected and the
 * switch is unset.
 */
export function transcriptionSwitchWarning(callTranscription: "true" | "false" | undefined, connected: boolean): string | null {
  if (callTranscription !== undefined || !connected) return null;
  return "Call transcription is off: CALL_TRANSCRIPTION is unset (the old speech-to-text key no longer turns it on). Set CALL_TRANSCRIPTION=true to transcribe calls through Codefox Admin";
}

/**
 * Which way Fennec's AI goes (`@codefox/shared/ai/mode.ts`): through Codefox
 * Admin's gateway when connected, else off. No other path exists.
 */
export function aiMode(): AiMode {
  return resolveAiMode(env(), { connected: adminConnected(env()) }).mode;
}

/**
 * Where uploaded proposal and partner-agreement files live, and a client's
 * documents under documents/. Production is the `proposals-data`
 * volume the deploy compose mounts at /app/uploads in the app and mcp
 * services; anywhere else it is ./uploads beside the checkout.
 */
export function proposalsDir(): string {
  return env().NODE_ENV === "production" ? "/app/uploads" : "./uploads";
}

/**
 * The web-push contact (VAPID `sub`, RFC 8292): who a push service writes to
 * about this sender. The operator's VAPID_SUBJECT; else this deployment's own
 * origin, which the RFC accepts as an https: URL (web-push refuses an http:
 * one, so a box on plain http sets VAPID_SUBJECT). It used to be
 * founders@codefox.ai, then a "founders" mailbox on the suite apex, which
 * named one company's mailbox for every install (Corwin).
 */
export function vapidSubject(): string {
  const { VAPID_SUBJECT, APP_ORIGIN } = env();
  return VAPID_SUBJECT ?? APP_ORIGIN;
}

/**
 * The configured region.
 *
 * Read straight off `process.env` rather than through `env()`, which is the
 * one deliberate exception in this file and worth the sentence: `normalize.ts`
 * is a pure, synchronous module with unit tests that construct no environment,
 * and `env()` throws when `DATABASE_URL` is absent. A phone number must not
 * become unnormalizable because a test did not set up a database URL.
 *
 * The value is still declared in `envSchema` above, so a real boot validates
 * it and a typo is a startup error rather than a silent fall back.
 */
export function phoneRegion(): PhoneRegion {
  const raw = configuredPhoneRegion();
  if (!raw) return PHONE_REGIONS[FALLBACK_PHONE_REGION];
  return PHONE_REGIONS[raw as PhoneRegionCode] ?? PHONE_REGIONS[FALLBACK_PHONE_REGION];
}

/**
 * Whether anybody has chosen the business clock (`BUSINESS_TIMEZONE` or the
 * instance's `business_timezone`) and the dialling region. False is a fresh
 * install running on UTC and no region, which the Overview asks an admin about.
 */
export function businessClockChosen(): { timeZone: boolean; phoneRegion: boolean } {
  return { timeZone: configuredTimeZone() !== undefined, phoneRegion: configuredPhoneRegion() !== undefined };
}

/**
 * The IANA timezone this instance's business day runs on.
 *
 * It decides `tasks.due_at`, the SLA deadline `completeTask` grades against,
 * `sequence_enrollments.next_run_at`, and the calendar day every nightly job
 * buckets by — all of them stored. Two hours out means a reply that arrived at
 * 17:00 local is written down as a breach.
 *
 * It is also what the UI renders dates in, via `displayTimeZone()`. That was
 * not true when this shipped, and the gap was the bug: the same instant was
 * one date in a server-rendered list, another in a client-rendered board, and
 * a third in the Reports pills. One zone, named once, answers all three.
 *
 * Read off `process.env` for the same reason as `phoneRegion` above:
 * `business-days.ts` is pure, synchronous and unit-tested without an
 * environment, and a business day must not become uncomputable because a test
 * did not set up a database URL. `envSchema` still validates the value on a
 * real boot, so a typo is a startup error rather than a silent UTC.
 */
export function businessTimeZone(): string {
  return resolveTimeZone(configuredTimeZone());
}

/**
 * The business calendar the instance stores (`business_week`,
 * `business_hours`, `business_holidays`; Corwin, Decisions 8 and 9), as
 * the last settings read found it. The box's variable wins wherever it is
 * set, as for the zone (`common/time-zone.ts`).
 */
export type CalendarVariable = "BUSINESS_WEEK" | "BUSINESS_HOURS" | "BUSINESS_HOLIDAYS";
// ponytail: one value per server process, as the zone keeps its own.
const STORED_CALENDAR = Symbol.for("fennec.storedBusinessCalendar");
const storedCalendar = globalThis as { [STORED_CALENDAR]?: Partial<Record<CalendarVariable, string>> };

/** Remember one stored calendar value (`getSettings` and `setClock` call it). */
export function rememberStoredCalendar(variable: CalendarVariable, value: string | undefined): void {
  storedCalendar[STORED_CALENDAR] = { ...storedCalendar[STORED_CALENDAR], [variable]: value };
}

/** The box's value where it sets one, else the instance's own. */
function calendarValue(variable: CalendarVariable): string | undefined {
  return process.env[variable]?.trim() || storedCalendar[STORED_CALENDAR]?.[variable];
}

/** What an instance gets while nobody has said: Monday to Friday, 0 being Sunday. */
export const FALLBACK_BUSINESS_WEEK = [1, 2, 3, 4, 5];

const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/**
 * "1,2,3,4,5", "sun mon tue wed thu" or "sun-thu" → the weekday numbers
 * (0 Sunday … 6 Saturday), ascending, once each; null when a part is not a
 * day or none is named. A range wraps past Saturday ("fri-mon").
 */
export function parseBusinessWeek(raw: unknown): number[] | null {
  const day = (part: string): number | null => {
    const text = part.trim().toLowerCase();
    if (/^[0-6]$/.test(text)) return Number(text);
    const at = text.length >= 3 ? DAY_NAMES.findIndex((name) => name.startsWith(text)) : -1;
    return at >= 0 ? at : null;
  };
  const picked = new Set<number>();
  for (const part of String(raw ?? "").split(/[,\s]+/).filter(Boolean)) {
    const [from, to, ...rest] = part.split("-");
    const a = day(from ?? "");
    const b = to === undefined ? a : day(to);
    if (a === null || b === null || rest.length > 0) return null;
    for (let d = a; ; d = (d + 1) % 7) {
      picked.add(d);
      if (d === b) break;
    }
  }
  return picked.size > 0 ? [...picked].sort((x, y) => x - y) : null;
}

/**
 * The weekdays the business works (0 Sunday … 6 Saturday). A day off the week
 * is closed like a public holiday by `isClosed` in `business-days.ts`. The week
 * still starts on Monday in reports and calendars, whatever days it works.
 */
export function businessWeek(): number[] {
  return parseBusinessWeek(calendarValue("BUSINESS_WEEK")) ?? FALLBACK_BUSINESS_WEEK;
}

/** What an instance that has never set `BUSINESS_HOURS` gets: the hours every
 *  instance ran on while they were compiled in. */
export const FALLBACK_BUSINESS_HOURS = "09:00-18:00";

/** The working day on the business clock, as zero-padded "HH:MM". */
export interface BusinessHours {
  start: string;
  end: string;
}

/**
 * "HH:MM-HH:MM" on a 24-hour clock with the start before the end, or null.
 *
 * No overnight shift: a day that closes after midnight is two calendar days,
 * and everything in `business-days.ts` counts in one.
 */
export function parseBusinessHours(raw: string | undefined): BusinessHours | null {
  const m = /^((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(raw?.trim() ?? "");
  // Both are zero-padded, so comparing the strings compares the times.
  return m && m[1]! < m[2]! ? { start: m[1]!, end: m[2]! } : null;
}

/**
 * The working hours this instance's business day runs on.
 *
 * They decide when the missed-call, document-view and signed-SOW pop-ups may
 * ring (outside them each waits for the next opening; every other pop-up rings
 * when it happens), when the morning task digest goes out (an hour before the
 * start), the deadline a missed call or a prepared paper is due by,
 * the first-response SLA `completeTask` grades against, and when a sequence
 * step may send. Like the zone, that is stored data: the answers are written
 * to `tasks.due_at`, `job_outbox.run_at` and
 * `sequence_enrollments.next_run_at`, so a change moves what is created
 * afterwards and nothing already written.
 *
 * Read off `process.env` like `businessTimeZone()` above, for the same reason:
 * `business-days.ts` is pure and synchronous, and its tests set no database
 * URL. `envSchema` refuses a malformed value on a real boot; this falls back
 * rather than throwing, so a bad value can never take a page down.
 */
export function businessHours(): BusinessHours {
  return parseBusinessHours(calendarValue("BUSINESS_HOURS")) ?? parseBusinessHours(FALLBACK_BUSINESS_HOURS)!;
}

/**
 * Comma- or space-separated YYYY-MM-DD dates, de-duplicated, or null when any
 * of them is not a real date. Empty parts are dropped, so a trailing comma is
 * not a startup error. The read-back through `Date.UTC` is what refuses
 * 2026-02-30, which the pattern alone would let roll over into March.
 */
export function parseHolidays(raw: string | undefined): string[] | null {
  const dates = (raw ?? "").split(/[,\s]+/).filter(Boolean);
  const real = dates.every((date) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    return m !== null && new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)).toISOString().slice(0, 10) === date;
  });
  return real ? [...new Set(dates)] : null;
}

/**
 * The public holidays this instance's business calendar closes on, as
 * YYYY-MM-DD dates in the business zone.
 *
 * A holiday is closed exactly like a Saturday (`isClosed` in
 * `business-days.ts`): no first-response SLA, close-of-business or
 * N-business-day due date lands on one, no sequence step sends, and the
 * working-hours pop-ups wait for the next opening. Dates do not recur, so the
 * list is rolled forward each year, and like the hours a change moves what is
 * computed afterwards and nothing already stored.
 *
 * Read off `process.env` like `businessHours()` above, for the same reason. A
 * value the boot would refuse falls back to no holidays rather than throwing.
 */
export function businessHolidays(): string[] {
  return parseHolidays(calendarValue("BUSINESS_HOLIDAYS")) ?? [];
}
export { PHONE_REGIONS, type PhoneRegion, type PhoneRegionCode } from "@/common/phone-regions";

/**
 * Normalized, lowercased Workspace domains allowed to sign in with Google — the
 * ones the operator wrote, less public mail domains, and nothing else. Empty
 * when `ALLOWED_EMAIL_DOMAINS` is unset or blank: Google then admits nobody by
 * domain (only addresses the instance knows, see `findOrCreateSsoUser`), and no
 * address counts as ours, neither a colleague nor internal mail.
 *
 * A public mail domain never counts, even listed: `foxden init` derives the
 * list from the admin's own address, so an owner@gmail.com install listed
 * gmail.com, and then every verified Gmail account signed in as a member, every
 * Gmail contact's mail was skipped as internal, and every Gmail signer was a
 * colleague. The suite already keeps that list for exactly this ("never
 * auto-provision these, even when allowlisted"), so it is the one used here.
 *
 * The shared shape defaults an unset list to codefox.ai, which is right on
 * Codefox's own box and wrong on every other: there it let any verified
 * @codefox.ai Google account into a client's CRM as a member, and counted
 * Codefox's mail as the client's internal mail (FNC-95). The default stays in
 * the shared shape because Corsac and Pampas still read it, and Fennec may not
 * redeclare the key, so this reads
 * the variable rather than the parsed value.
 *
 * Off `process.env` rather than through `env()`, as `disabledModuleNames` below
 * is: `modules/settings/registry.ts` lists this for `list_settings`, and its
 * unit tests run against a fake database with no `DATABASE_URL`, where `env()`,
 * which validates the whole schema, would throw.
 */
export function allowedEmailDomains(): string[] {
  return listedEmailDomains().filter((d) => !NON_PROVISIONABLE_DOMAINS.includes(d));
}

/** The listed domains `allowedEmailDomains` drops. Settings and `list_settings`
 *  name them beside the list, rather than a log line on every call. */
export function ignoredEmailDomains(): string[] {
  return listedEmailDomains().filter((d) => NON_PROVISIONABLE_DOMAINS.includes(d));
}

function listedEmailDomains(): string[] {
  return sharedAllowedEmailDomains(process.env.ALLOWED_EMAIL_DOMAINS ?? "");
}

/**
 * Arctic's current secret plus the legacy secret during the compatibility
 * window. Distinct values are both accepted so producers can migrate without
 * a coordinated cutover; duplicate values are verified only once.
 */
export function arcticWebhookSecrets(): string[] {
  return [env().ARCTIC_WEBHOOK_SECRET, env().RECALL_WEBHOOK_SECRET].filter(
    (secret, index, all): secret is string => Boolean(secret) && all.indexOf(secret) === index,
  );
}

/**
 * The tokens CloudTalk may present: the current one, plus the one being retired
 * while a rotation is under way. Nothing when the current one is unset — the
 * retiring token alone must not open an endpoint the operator switched off.
 */
export function cloudtalkWebhookTokens(): string[] {
  const { CLOUDTALK_WEBHOOK_TOKEN: current, CLOUDTALK_WEBHOOK_TOKEN_PREVIOUS: previous } = env();
  if (!current) return [];
  return previous && previous !== current ? [current, previous] : [current];
}

/** Central sign-in through Codefox Admin, or null when this instance has not
 *  cut over. The client id is fixed: admin registers the `fennec` client with
 *  this exact redirect URI (`modules/oidc/clients.ts`), derived from APP_ORIGIN
 *  and never from a request Host. The derivation is `codefoxConfigFromEnv`
 *  (`@codefox/shared/auth/codefox-client`), with APP_ORIGIN passed as the
 *  origin (Fennec's name for the fact the others call BASE_URL). */
export function codefoxAuthConfig(): { issuer: string; clientId: string; redirectUri: string } | null {
  const e = env();
  return codefoxConfigFromEnv("fennec", { CODEFOX_AUTH_ISSUER: e.CODEFOX_AUTH_ISSUER, BASE_URL: e.APP_ORIGIN });
}

/** Admin's People page when this instance signs in through Admin, else null —
 *  Settings → People then points there instead of offering its own invite
 *  form. See `centralDirectory` in @codefox/shared/access. */
export function centralDirectoryConfig(): CentralDirectory | null {
  const { CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN } = env();
  return centralDirectory({ CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN });
}

/** Who manages this instance's people: Codefox Admin, or Fennec's own
 *  Settings → People (`PEOPLE_MANAGED_BY`; blank is `fennec`). */
export function peopleManagedBy(): "admin" | "fennec" {
  return env().PEOPLE_MANAGED_BY;
}

/**
 * Microsoft Entra ID sign-in config, or null when this instance has not set it
 * up. The redirect URI is derived from `APP_ORIGIN` and never from a request
 * Host — the same rule `codefoxAuthConfig` follows, for the same reason: a
 * Host-derived redirect is an attacker-chosen one.
 *
 * Null when the tenant allowlist is empty even if the client is set — an empty
 * allowlist is not a lenient configuration, it is a missing one
 * (`entraCredentials` in @codefox/shared/env).
 */
export function entraConfig(): EntraConfig | null {
  const credentials = entraCredentials(env());
  if (!credentials) return null;
  return { ...credentials, redirectUri: relayRedirectUri(env(), "fennec.entra", `${env().APP_ORIGIN}/api/auth/entra/callback`) };
}

/**
 * The Entra registration as Microsoft 365 mail and calendar uses it, or null
 * when it is incomplete. The same credentials and tenant allowlist as sign-in,
 * a redirect URI of its own (from `APP_ORIGIN`, never a request Host).
 */
export function microsoftMailConfig(): (EntraConfig & { tenantSegment: string }) | null {
  return microsoftConnectConfig(env(), relayRedirectUri(env(), "fennec.microsoft", `${env().APP_ORIGIN}/api/integrations/microsoft/callback`));
}

/** ENGAGEMENT_MAILBOXES as lowercase addresses; undefined when it is not set. */
export function engagementMailboxes(): string[] | undefined {
  return env()
    .ENGAGEMENT_MAILBOXES?.split(",")
    .map((m) => m.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Whether the rollup reads named Outlook mailboxes as the app, said once so the
 * job and Settings cannot disagree. Off unless MICROSOFT_APPLICATION_MAIL=true.
 * `problem` is the operator's sentence for a box that asked for it and cannot
 * have it. The list is never defaulted to the team or the directory: naming the
 * mailboxes is the limit on what an application permission could reach.
 */
export function microsoftApplicationMail():
  | { state: "off" }
  | { state: "misconfigured"; problem: string }
  | { state: "on"; mailboxes: string[] } {
  if (env().MICROSOFT_APPLICATION_MAIL !== "true") return { state: "off" };
  const problem = (text: string) => ({ state: "misconfigured" as const, problem: `MICROSOFT_APPLICATION_MAIL is on, but ${text}` });
  if (env().MICROSOFT_PROVIDER !== "microsoft") return problem("MICROSOFT_PROVIDER is not microsoft, so no Outlook mailbox is read.");
  const config = microsoftMailConfig();
  if (!config) return problem("the Entra app is not complete: it needs ENTRA_CLIENT_ID, ENTRA_CLIENT_SECRET and ENTRA_ALLOWED_TENANTS.");
  if (!isEntraTenantId(config.tenantSegment)) {
    return problem(
      "ENTRA_ALLOWED_TENANTS must be exactly one directory (tenant) id. Microsoft gives an application token only for one named tenant, so `common`, `organizations` or a list of several cannot be used.",
    );
  }
  const mailboxes = engagementMailboxes();
  if (!mailboxes?.length) return problem("ENGAGEMENT_MAILBOXES is empty. It must name each mailbox to read: this mode never reads a whole directory.");
  return { state: "on", mailboxes };
}

/**
 * The optional modules this instance has switched off.
 *
 * Read off `process.env` rather than through `env()`, for the same reason as
 * `phoneRegion` and `businessTimeZone` above: `env()` validates the whole
 * schema, so asking which modules are on would throw in any context without a
 * `DATABASE_URL` — including `modules/settings/registry.ts`, whose unit tests
 * run against a fake database on purpose. `envSchema` still refuses an unknown
 * module name on a real boot, so a typo is a startup error rather than a
 * module silently staying on.
 *
 * Names that are not optional modules are dropped rather than returned, so a
 * caller can trust the type. `src/proxy.ts` keeps its own copy of this parse
 * deliberately — it runs before the app and imports nothing from `config/`.
 */
export function disabledModuleNames(): OptionalModule[] {
  const named = (process.env.DISABLED_MODULES ?? "")
    .split(/[,\s]+/)
    .map((m) => m.trim())
    .filter(Boolean);
  return OPTIONAL_MODULES.filter((m) => named.includes(m));
}

/** Feature flags derived from optional env groups. */
export const features = {
  /** Sign-in delegated to Codefox Admin; while on, the `googleSso` and
   *  `entraSso` doors are dark (`signInDoors`). */
  codefoxSso: () => codefoxAuthConfig() !== null,
  /** Codefox Admin invites, sets roles and removes access; Settings → People
   *  only shows the roster (`PEOPLE_MANAGED_BY=admin`). */
  peopleFromAdmin: () => peopleManagedBy() === "admin",
  /**
   * Is this optional module switched on? Everything is on unless
   * `DISABLED_MODULES` names it — see OPTIONAL_MODULES above.
   *
   * Honoured in five places, and it has to be all five: the sidebar and the
   * settings tabs (so it is not offered), the module's routes (so typing the
   * URL does not reach it — hiding a link is not access control), MCP tool
   * registration (so an agent's tool list describes the instance it is talking
   * to), and the module's own background work (so switching it off stops what
   * it was doing rather than only hiding where you watched it).
   *
   * That last one was the gap: `sequence.tick` kept advancing enrolments and
   * sending mail to a client's customers every ten minutes after the module was
   * switched off, with `/sequences` 404ing so there was nowhere left to stop
   * them. Where the guard goes matters — at the service the job calls, not at
   * the worker's enqueue, so the tick already queued across a restart is caught
   * too.
   */
  module: (name: OptionalModule): boolean => !disabledModuleNames().includes(name),
  /** The modules that are on, so a caller does not keep its own copy of the
   *  list — the same shape as `enabledAcquisitionSources` below. */
  enabledModules: (): OptionalModule[] =>
    OPTIONAL_MODULES.filter((m) => !disabledModuleNames().includes(m)),

  /** Microsoft Entra ID sign-in is configured. Standalone, an instance may
   *  offer Entra beside Google, or Entra alone; under `codefoxSso` its door is
   *  dark whatever this says (`signInDoors`). */
  entraSso: () => entraConfig() !== null,
  // Sign-in needs the real OAuth client — the mock provider serves sample
  // data but cannot authenticate anyone, so SSO stays off under it. It does
  // not need a domain: with none (or only public mail ones) Google admits
  // nobody by domain, and still lets in the addresses the instance knows —
  // members, invitations, the first owner (`findOrCreateSsoUser`). That is how
  // a team on Gmail signs in at all.
  googleSso: () =>
    env().GOOGLE_PROVIDER === "google" && Boolean(env().GOOGLE_CLIENT_ID && env().GOOGLE_CLIENT_SECRET),
  /**
   * Google for sign-in only (GOOGLE_SIGNIN_ONLY=true). The one client does two
   * jobs — signing people in, and the Gmail/Calendar/Directory read the same
   * consent grants — and until this the only way to stop the second was
   * GOOGLE_PROVIDER=off, which stopped the first too. On an OAuth app whose
   * user type is External, gmail.readonly is a restricted scope Google has to
   * verify before general use, so every sign-in waited on a review that only
   * the mail needed.
   *
   * Under it the sign-in URL asks for identity alone, the callback stores no
   * grant, and `google()` below is off: the panels, the integration routes and
   * its MCP tools go with it. The background readers ask this directly, since
   * mail already granted is otherwise still read: `runAutoSync`,
   * `backfillContactHistory` and the service-account rollup. `googleSso()` is
   * untouched by it.
   */
  googleSignInOnly: () => env().GOOGLE_SIGNIN_ONLY === "true",
  email: () => Boolean(env().RESEND_API_KEY || env().SMTP_URL),
  push: () => Boolean(env().VAPID_PUBLIC_KEY && env().VAPID_PRIVATE_KEY),
  websiteWebhook: () => Boolean(env().WEBSITE_WEBHOOK_SECRET),
  arcticWebhook: () => arcticWebhookSecrets().length > 0,
  /** Corsac Sign events in. */
  corsac: () => Boolean(env().CORSAC_WEBHOOK_SECRET),
  /** Corsac's public webhooks in — a signer opening a document (play 15), or signing it. */
  corsacActivity: () => Boolean(env().CORSAC_ACTIVITY_WEBHOOK_SECRET),
  /** Signed file fetches back out — needs the pin as well as the secret. */
  corsacFiles: () => Boolean(env().CORSAC_WEBHOOK_SECRET && env().CORSAC_ORIGIN),
  /** Paper drafted in Corsac at a deal stage — needs the key AND the pin. */
  corsacPaper: () => Boolean(env().CORSAC_API_KEY && env().CORSAC_ORIGIN),
  /** Cape Calls in (webhook + contact lookup): the pair secret alone. */
  capeWebhook: () => Boolean(env().CAPE_FENNEC_SECRET),
  /** Cape out (recording play, Call with Cape): the secret AND Cape's origin. */
  capeLink: () => Boolean(env().CAPE_FENNEC_SECRET && env().CAPE_ORIGIN),
  /** Cape is the dialler: "Call with Cape" replaces CloudTalk's button, and Cape's calls move leads. Its own switch. */
  capeDial: () => features.capeLink() && ["1", "on", "true"].includes(env().CAPE_DIAL ?? ""),
  /** Library paired: the secret AND Library's origin. What the Library choice for client documents needs. */
  libraryPair: () => Boolean(env().LIBRARY_FENNEC_SECRET && env().LIBRARY_ORIGIN),
  /** Culpeo paired (its lookup and "Add as a lead"): the pair secret alone. */
  culpeoLink: () => Boolean(env().CULPEO_FENNEC_SECRET),
  /** A quote's Download PDF: the box runs the suite renderer and names it. */
  quotePdf: () => Boolean(env().FENNEC_RENDERER_URL),
  cloudtalkWebhook: () => Boolean(env().CLOUDTALK_WEBHOOK_TOKEN),
  /**
   * Is this instance on CloudTalk at all — by either half of it?
   *
   * The two predicates below answer narrower questions (are calls logged to us,
   * can we place one), and between them they left no way to ask the broad one.
   * So the click-to-call button rendered on every phone number of every
   * instance, and with no API keys it fell back to a `ct+tel:` link — a URL
   * scheme that only resolves if the CloudTalk desktop app is installed. On an
   * instance that has never heard of CloudTalk that is a button which does
   * nothing, beside every number in the CRM.
   */
  cloudtalk: () =>
    Boolean(env().CLOUDTALK_WEBHOOK_TOKEN) ||
    Boolean(env().CLOUDTALK_API_KEY_ID && env().CLOUDTALK_API_SECRET),
  /** CloudTalk click-to-call via the Make Call API — on when the REST key pair is
   * set (the same keys the recording fetch uses). Off ⇒ an instance logging
   * CloudTalk calls falls back to the ct+tel: desktop link; with no CloudTalk at
   * all (`cloudtalk()`), phone numbers get no call button. */
  cloudtalkCall: () => Boolean(env().CLOUDTALK_API_KEY_ID && env().CLOUDTALK_API_SECRET),
  /** Fennec → Pulse qualified/signed events (needs Pulse's URL + shared secret). */
  pulseHandoff: () => Boolean(env().PULSE_HANDOFF_URL && env().PULSE_HANDOFF_SECRET),
  /** The suite bug-report button in the sidebar (needs Pulse's origin + secret). */
  bugReports: () => bugReportDestination() !== null,
  /** Lusha contact enrichment — on when an API key is configured. */
  lusha: () => Boolean(env().LUSHA_API_KEY),
  /** The outbound agents' Slack channel: read for their posts, written for feedback. */
  outboundAgents: () => Boolean(env().SLACK_BOT_TOKEN && env().OUTBOUND_SLACK_CHANNEL),
  /** Polling Codefox Auth's access-change feed. */
  accessFeed: () =>
    Boolean(env().CODEFOX_AUTH_ORIGIN && env().CODEFOX_AUTH_FEED_SECRET),
  /** The fleet-wide MCP audit rail — producer worker flushes + directive
   *  applier polls. Idle without both variables. */
  mcpAuditRail: () =>
    Boolean(env().ADMIN_ORIGIN && env().CODEFOX_AUTH_FEED_SECRET),
  /**
   * Connected to Codefox Admin's AI gateway (`POST /api/llm/complete`), the
   * only way AI runs in the suite.
   *
   * Reuses `CODEFOX_AUTH_ORIGIN`/`CODEFOX_AUTH_FEED_SECRET` — the same origin
   * and per-app secret the access feed already signs with — rather than a new
   * pair of vars for what is, transport-wise, the same trust relationship with
   * the same counterparty. No credential exists until both are set. Chat AI
   * is available exactly when this is true (`llm()`).
   */
  llmGateway: () => adminConnected(env()),
  /**
   * Chat AI is available: through Codefox Admin's gateway (`aiMode()`). Off,
   * every AI surface stays dark and says AI_OFF_WORDS.
   */
  llm: () => aiMode() !== "off",
  /** Per-call transcript signal extraction — gated AND requires chat AI (a fast-tier call). */
  callSignalExtraction: () => env().CALL_SIGNAL_EXTRACTION === "true" && features.llm(),
  /**
   * Self-transcription of call audio: on when Fennec's own switch says so and
   * there is somewhere to send the audio (`callTranscriptionRoute`).
   */
  callTranscription: () => features.callTranscriptionRoute() !== null,
  /**
   * Where a call's audio is transcribed, or null when it is not: Codefox
   * Admin's `transcribe` tier, on the same signed credential as `llmGateway`,
   * when CALL_TRANSCRIPTION=true. Switched on without Admin: null, and the
   * integrations row says what to set.
   */
  callTranscriptionRoute: (): "gateway" | null => {
    const e = env();
    if (e.CALL_TRANSCRIPTION !== "true") return null;
    return resolveAiMode(e, { connected: adminConnected(e) }).mode === "gateway" ? "gateway" : null;
  },
  google: () =>
    !features.googleSignInOnly() &&
    (env().GOOGLE_PROVIDER === "mock" ||
      (env().GOOGLE_PROVIDER === "google" &&
        Boolean(env().GOOGLE_CLIENT_ID && env().GOOGLE_CLIENT_SECRET))),
  /**
   * Microsoft 365 (Outlook mail + calendar) through Graph: the panels, the
   * integration routes and the background sync. `mock` counts, as it does for
   * `google()`: the panels work on sample data and the sync writes nothing.
   */
  microsoft: () =>
    env().MICROSOFT_PROVIDER === "mock" ||
    (env().MICROSOFT_PROVIDER === "microsoft" && microsoftMailConfig() !== null),
  /** Some mailbox and calendar provider is on: Google, Microsoft 365, or both. */
  mailSync: () => features.google() || features.microsoft(),
  /**
   * The nightly team-mailbox rollup (`engagement.recompute`) — the job's own
   * gates, said once so describe_instance and Reports → Engagement cannot tell
   * an operator something different from what the job does. Not `google()`:
   * the service account is a credential of its own and needs no OAuth client.
   * `mock` counts, as it does there: the job writes invented aggregates.
   */
  googleEngagement: () =>
    !features.googleSignInOnly() &&
    (env().GOOGLE_PROVIDER === "mock" ||
      (env().GOOGLE_PROVIDER === "google" && Boolean(env().GOOGLE_SA_KEY_BASE64))),
  /** Outlook's half needs no credential of its own: the mailboxes people connected, and with `microsoftApplicationMail` the named ones, on the same registration. `mock` counts, as Google's does: the job writes invented aggregates. */
  microsoftEngagement: () =>
    env().MICROSOFT_PROVIDER === "mock" ||
    (env().MICROSOFT_PROVIDER === "microsoft" && microsoftMailConfig() !== null),
  engagementRollup: () => features.googleEngagement() || features.microsoftEngagement(),
  acquisitionWorker: () => Boolean(env().ACQUISITION_WORKER_SECRET),
  /** Fixed at what production runs. */
  acquisitionAdapter: (sourceType: string) => {
    const values: Record<string, boolean> = {
      linkedin_jobs: true,
      crm_engagement: true,
    };
    return values[sourceType] ?? false;
  },
  /** Exactly the source types `acquisitionAdapter` knows about, so a caller can
   *  resolve "which of these are on" without keeping its own copy of the list. */
  enabledAcquisitionSources: (): string[] =>
    ACQUISITION_SOURCE_TYPES.filter((s) => features.acquisitionAdapter(s)),
};

/**
 * The acquisition source types that run, beside the flags they key.
 *
 * The campaign form had its own copy and hardcoded `disabled = key ===
 * "launch_feed"`, which disagreed with these flags in both directions: turning
 * one ON did nothing in the form, and turning one OFF left the form offering a
 * source the save action then refused. The list cannot live in the form —
 * that module is `"use client"`, and every export of a client module is a client
 * reference a Server Component cannot read.
 */
export const ACQUISITION_SOURCE_TYPES = [
  "linkedin_jobs",
  "crm_engagement",
] as const;
