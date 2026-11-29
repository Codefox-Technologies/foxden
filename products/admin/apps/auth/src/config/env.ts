import { z } from "zod/v3";
import {
  appSecretShape,
  bugIntakeDestination,
  bugIntakeShape,
  entraCredentials,
  entraOAuthShape,
  googleOAuthShape,
  senderAddress,
  stripBlanks,
  suiteEventsPrivateShape,
  withSuiteOrigins,
} from "@codefox/shared/env";
import { applyRetiredKeys } from "@codefox/shared/env/retired.ts";
import { suiteLink } from "@codefox/shared/env/suite.ts";
import { parsePrivateTargets } from "@codefox/shared/net/outbound.ts";
import { domainOf, freeMailDomainIssue, isFreeMailDomain } from "@codefox/shared/tenancy/domains.ts";
import { verifySignature } from "@codefox/shared/contracts/hmac.ts";
import type { EntraConfig } from "@codefox/shared/auth/entra.ts";
import { PROVIDER_IDS, providerSpec } from "@/modules/llm/providers";

/**
 * Fail-closed typed env parsing (house convention, copied from apps/crm).
 *
 * Required vars crash the process at first access with a readable multi-line
 * error. Parsing is lazy so `next build` succeeds without production secrets —
 * the Dockerfile's build-time placeholders exist for the same reason.
 *
 * This service holds the identity records for the whole suite, so there are no
 * "degrade gracefully" groups here yet: every variable below is required, and a
 * missing one stops the process rather than starting a service that silently
 * cannot sign, cannot find its home org, or cannot decrypt its keyring.
 */

/**
 * `z.string().url()` only checks that `new URL()` parses, which accepts any
 * scheme at all — `auth:auth@localhost/db` passes it. That would let a typo'd
 * connection string through a check whose error message promises otherwise, so
 * the scheme is checked explicitly.
 */
function isPostgresUrl(value: string): boolean {
  try {
    return ["postgres:", "postgresql:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** A lowercase DNS name with at least two labels — `codefox.ai`, `hosted.codefox.ai`. */
const DNS_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

const envObject = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),

  DATABASE_URL: z
    .string()
    .refine(isPostgresUrl, { message: "DATABASE_URL must be a valid postgres:// URL" }),
  ...appSecretShape,
  APP_ORIGIN: z.string().url().default("http://localhost:3000"),

  /**
   * Codefox's own organization — the one org whose identities may be granted
   * the home-org-only apps (Fennec, the management console itself). Amendment
   * G2: a `fennec` grant is total access to Codefox's own CRM data, because the
   * CRM has no tenancy columns at all.
   *
   * Validated for *shape* here, not existence: the row it names is checked
   * against the database by the code that uses it, and a shape check is what
   * stops a malformed value being interpolated into an id comparison. The DB
   * still enforces "exactly one home org" on its own (orgs_single_home).
   */
  HOME_ORG_ID: z
    .string()
    .regex(/^org_[a-z0-9_]+$/, "HOME_ORG_ID must match ^org_[a-z0-9_]+$ (e.g. org_codefox)"),

  /**
   * Google OAuth client for the console's own sign-in.
   *
   * **Optional, and that is a deliberate exception to this file's "everything
   * is required" rule.** `next build` runs with placeholder secrets (see the
   * Dockerfile), and a required credential here would make the image
   * unbuildable without the real one. The fail-closed half lives at the door
   * instead: `googleOidcConfig()` returns `null` when either is unset, and the
   * sign-in route refuses with an operator-readable message rather than
   * redirecting to a Google URL with `client_id=undefined`.
   *
   * There is no password path in this console — refusing is the whole failure
   * mode, never a fallback to something weaker.
   *
   * Formerly `AUTH_GOOGLE_CLIENT_*`; an old `.env` still boots through the
   * rename rows in the shared `RETIRED_ENV_KEYS` ledger (issue #1009).
   */
  ...googleOAuthShape,

  /**
   * The Microsoft Entra ID app registration — the console's Microsoft 365
   * counterpart to the Google pair above. Optional for the same build-time
   * reason, and fail-closed the same way: `entraConfig()` returns `null` unless
   * all three are set, and an empty tenant allowlist counts as unset.
   */
  ...entraOAuthShape,

  /**
   * The address that becomes the first `management` owner on an empty database.
   *
   * A console with no admins cannot grant anyone the app that lets them grant
   * things — so the very first sign-in has to be able to bootstrap itself. This
   * variable is the entire authorization for that: the address must match
   * exactly, `identities` must be empty of `management` holders, and the org
   * must be the home org. All three, checked in `bootstrapIfFirstRun`.
   *
   * Leave it unset after the first admin exists. It is not consulted once a
   * live `management` grant exists, but an unset variable cannot be
   * mis-typed into one either.
   */
  BOOTSTRAP_ADMIN_EMAIL: z
    .string()
    .email()
    .superRefine((value, ctx) => {
      // The home organization takes its domain from this address, and every address on the home domain is console
      // staff. On gmail.com that is every Gmail account there is.
      if (isFreeMailDomain(domainOf(value))) {
        ctx.addIssue({
          code: "custom",
          message:
            `BOOTSTRAP_ADMIN_EMAIL is on ${domainOf(value)}, a free-mail domain: the home organization takes its domain ` +
            "from this address, so every account there would become staff. Use an address on your organisation's own domain",
        });
      }
    })
    .optional(),

  /**
   * The company's name as `foxden init` was given it (`--org-name`, or the suite's `ORG_NAME` fact). Read once:
   * the home organization is created with it on the first sign-in (`ensureHomeOrg`), so the products that read the
   * name from Admin start with the one typed at install, not the email's domain. Renamed on Home or Company after
   * that; changing this variable later renames nothing. Unset, the home organization is named after its domain.
   */
  ORG_NAME: z.string().trim().max(200, "ORG_NAME is at most 200 characters").optional(),

  /**
   * The setup link's token: `/welcome?token=<this>` signs `BOOTSTRAP_ADMIN_EMAIL`
   * in, so a fresh install has a way in before any mail sender or provider
   * client exists. The installer generates it; it is never typed by a person.
   *
   * Optional: unset, there is no setup link at all. The link is open only
   * while the console has no active Owner, or has no way to sign in configured
   * (`modules/signin/setup-link.ts` holds the rule), so leaving it set on a
   * console that has both is inert, like `BOOTSTRAP_ADMIN_EMAIL`.
   */
  ADMIN_SETUP_TOKEN: z.string().min(32, "ADMIN_SETUP_TOKEN must be at least 32 characters (the installer generates it)").optional(),

  /**
   * The Foxden playground's shared demo only (`products/cloud/playground/suite.compose.yml`): the one
   * address the sign-in page's "Enter the demo" button signs anybody in as, with no proof at all
   * (`modules/signin/demo-door.ts`). Never written by `foxden init` and never in a manifest: on a real
   * console it would hand the console to whoever pressed the button. Unset, the default, there is no button
   * and the route answers 404.
   */
  ADMIN_DEMO_SIGNIN_EMAIL: z.string().trim().toLowerCase().email("ADMIN_DEMO_SIGNIN_EMAIL must be one email address").optional(),

  /**
   * The explicit "this server is a playground" switch the demo door needs: `on` (case and spaces ignored) or
   * unset. `ADMIN_DEMO_SIGNIN_EMAIL` is refused at boot without it (`envSchema`'s last check) and the door stays
   * off (`demoDoorEmail`), so a stray copy of the demo address into a real console's `.env` cannot hand it to
   * whoever presses the button. Set by `products/cloud/playground/suite.compose.yml` only; never by `foxden init`.
   */
  ADMIN_PLAYGROUND: z.string().trim().toLowerCase().optional(),

  /**
   * The playground's other people, for the same door and nothing else: `email=Role` pairs, comma separated
   * (`ruth@example.com=Account manager,jonah@example.com=Operations lead`). Each is somebody the demo's seed made,
   * who works in the products with the access of a team member, and the sign-in page offers "Enter as" a role
   * beside the Owner's button so a visitor sees the suite as each kind of person does. Meaningless without
   * `ADMIN_DEMO_SIGNIN_EMAIL`, never written by `foxden init`, and unset there is no choice of person.
   */
  ADMIN_DEMO_PERSONAS: z.string().trim().optional(),

  /**
   * Mail delivery for the email sign-in fallback — the console's second door.
   *
   * Optional for the same reason as the OAuth pair, and fail-closed at the same
   * place: `emailSignInConfig()` returns `null` when either is unset, the
   * sign-in page then renders no email form, and the routes refuse rather than
   * pretending to have sent something.
   *
   * This exists because Google sign-in has one failure it cannot recover from
   * by itself: an OAuth client that does not list this origin's redirect URI
   * locks out *everybody*, including whoever would go and register it. A
   * mailbox path that does not depend on the OAuth client being correct is the
   * difference between a misconfiguration and an unrecoverable lockout.
   */
  RESEND_API_KEY: z.string().min(1).optional(),
  /** Explicit wins; unset, it is `Codefox Management <admin@<apex>>` (see `emailSignInConfig`). */
  RESEND_FROM_EMAIL: z.string().min(1).optional(),

  /**
   * Comma-separated domains this console admits without an invitation —
   * `codefox.ai` on the live deployment.
   *
   * Optional, and its absence is not "allow everything": `allowedDomains()`
   * falls back to the home organization's own domain, and an empty result means
   * invitation-only. See the note there on why a missing value must fail loud
   * rather than quiet.
   */
  SIGNIN_ALLOWED_DOMAINS: z
    .string()
    .min(1)
    .superRefine((value, ctx) => {
      const issue = freeMailDomainIssue("SIGNIN_ALLOWED_DOMAINS", value);
      if (issue) ctx.addIssue({ code: "custom", message: issue });
    })
    .optional(),


  /**
   * Per-app shared secrets for the access-change feed, one per consumer.
   *
   * **One secret per app, never one for all of them.** The feed is scoped by
   * `?app=`, and a single shared secret would let Arctic's credentials read
   * Fennec's feed — which is the membership of Codefox's own CRM. Separate
   * secrets make the scope check a consequence of who is asking rather than a
   * parameter they supply.
   *
   * Optional since issue #1009: unset, the secret is derived from
   * `CODEFOX_BOX_KEY` on a box whose `CODEFOX_SUITE` lists both sides, and a set
   * value keeps authenticating alongside the derived one so products can move
   * over one at a time. See `feedSecretsFor`.
   */
  FEED_SECRET_RECALL: z.string().min(32).optional(),
  FEED_SECRET_FENNEC: z.string().min(32).optional(),
  /**
   * Corsac Sign's feed secret (— Corsac's SSO + feed wiring).
   * The same value lives as `CODEFOX_AUTH_FEED_SECRET` on the corsac stack.
   * Nothing validates the match: a mismatch surfaces as `unauthorized` on the
   * dashboard's suite panel, which is why that panel exists.
   */
  FEED_SECRET_CORSAC: z.string().min(32).optional(),
  /**
   * Pulse's feed secret (2026-08-25 — added for the fleet-wide MCP audit rail;
   * Pulse produces MCP call events into admin over the same HMAC scheme as the
   * access feed, and admin publishes MCP control directives back). Same
   * per-app secret rule as the other three. The same value lives as
   * `CODEFOX_AUTH_FEED_SECRET` on the pulse stack.
   *
   * The header comment above still notes "Pulse is dormant" — that was true
   * when the access feed was the only consumer of these secrets. It isn't
   * now; Pulse is a live console with a live MCP surface, and the MCP feed
   * needs it. The access feed remains uninterested in Pulse, and
   * `feedSecretFor` still lets it stay so (see 0011/0012 migrations).
   */
  FEED_SECRET_PULSE: z.string().min(32).optional(),

  /**
   * Pampas Forms' secret, minted with the LLM-gateway pairing and, since
   * 2026-08-31, doing double duty: it authenticates `/api/llm/complete` calls
   * AND the access-feed poll Pampas started making when it wired SSO. One
   * credential per product per console — the same value lives as
   * `CODEFOX_AUTH_FEED_SECRET` on the pampas stack.
   */
  FEED_SECRET_PAMPAS: z.string().min(32).optional(),

  /**
   * Culpeo's secret (`products/communications`, the customer-comms agent;
   * Codefox's own runs at agent.codefox.ai). Same per-app secret rule as the
   * other five. The same value lives as `CODEFOX_AUTH_FEED_SECRET` on the
   * communications stack this console is paired with (`COMMUNICATIONS_ORIGIN`).
   */
  FEED_SECRET_COMMUNICATIONS: z.string().min(32).optional(),

  /**
   * Cape Calls' secret (`products/cape`), minted for the LLM gateway: Cape's
   * call summaries go through `/api/llm/complete` as app `cape` (stage 10).
   * Since Cape wired sign-in through this console it also
   * authenticates Cape's access-feed poll, its link report and this console's
   * mirror probe — the Pampas arrangement. The same value lives as
   * `CODEFOX_AUTH_FEED_SECRET` on the cape stack.
   */
  FEED_SECRET_CAPE: z.string().min(32).optional(),

  /**
   * Library's secret (`products/library`, the wiki, versioned docs and rooms):
   * its access-feed poll, its link report at sign-in, the member invitation
   * (agents included) and this console's mirror probe. The same value lives as
   * `CODEFOX_AUTH_FEED_SECRET` on the library stack.
   */
  FEED_SECRET_LIBRARY: z.string().min(32).optional(),

  /**
   * Origins the console reads live stats from, for the dashboard's suite
   * mirror. Read-only, best-effort, and never on a login path — the dashboard
   * renders with the panel marked unreachable when one is down.
   */
  RECALL_ORIGIN: z.string().url().optional(),
  FENNEC_ORIGIN: z.string().url().optional(),
  CORSAC_ORIGIN: z.string().url().optional(),
  PAMPAS_ORIGIN: z.string().url().optional(),
  COMMUNICATIONS_ORIGIN: z.string().url().optional(),
  CAPE_ORIGIN: z.string().url().optional(),
  LIBRARY_ORIGIN: z.string().url().optional(),

  /**
   * Ask Codefox in every product's command palette: the hosted chat page of the Culpeo agent that answers
   * (`https://agent.example.com/chat/general`). Unset, the palette offers no Ask row and nothing a person types
   * leaves the suite for it: off by default, because the agent can be another company's server.
   * Codefox's own deployment names agent.codefox.ai here.
   */
  PALETTE_ASK_URL: z
    .string()
    .url()
    .refine((v) => /^https:\/\/[^/]+\/chat\/[A-Za-z0-9_-]+\/?$/.test(v), "PALETTE_ASK_URL is a Culpeo chat page: https://<host>/chat/<inbox>")
    .optional(),

  /**
   * The gateway's files (`suite_files`) are kept in Library whenever the box links the two
   * (`LIBRARY_ORIGIN` above plus `LIBRARY_FILES_SECRET`, which `productObjectStore` reads from the
   * raw environment, like every product's), and in this directory only standalone
   * (`modules/suite-files/store.ts`). The deploy compose pins
   * `/data`, its `files` volume.
   */
  STORAGE_DIR: z.string().default("./data"),

  /**
   * The suite bug-report button in the console's rail. `PULSE_ORIGIN` joins the
   * five above (and is resolved from `CODEFOX_APEX` like them); the secret is
   * what makes it a channel rather than a link. Unset ⇒ the button is not drawn
   * and `POST /api/bug-report` answers 503 — a peer origin an apex resolved for
   * free must never start posting somewhere nobody asked it to.
   */
  ...bugIntakeShape,

  /**
   * The one Anthropic credential in the whole estate, post-centralization —
   * see the LLM gateway plan. Optional for the same build-time reason as the
   * OAuth pair: `next build` runs against placeholder secrets, and a required
   * key here would make the image unbuildable without the real one.
   *
   * Missing key ⇒ `anthropicGatewayConfig()` returns `null`, the gateway
   * route refuses with `gateway_not_configured`, and nothing else in this app
   * throws at boot. There is no fallback provider from here — a client whose
   * key is unset gets a coded refusal, never a silent pass-through to some
   * weaker or unmetered path.
   */
  /**
   * The GitHub PAT `/api/cli/download/:asset` uses to fetch foxden release
   * assets on a caller's behalf. `Contents: read` on Codefox-Technologies/foxden
   * and nothing else.
   *
   * It lives here, in one sops-managed environment, precisely so it never has
   * to live anywhere else: GitHub cannot grant release assets without granting
   * the repository, so every copy of this token handed to a person is a copy of
   * the monorepo handed to them. Optional so a deployment without CLI
   * distribution still boots — the route answers 503 and says which half is
   * missing, rather than the app refusing to start.
   */
  FOXDEN_RELEASE_TOKEN: z.string().min(1).optional(),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  /**
   * Override for the Anthropic API base URL — test doubles and any future
   * regional/proxy endpoint. The only vendor that keeps one: the other six
   * base URLs are constants in `providers.ts` (issue #1009). Defaults to the public API in
   * `anthropicGatewayConfig()`, never here, so "unset" and "explicitly
   * default" stay distinguishable in the parsed env.
   */
  ANTHROPIC_BASE_URL: z.string().url().optional(),

  /**
   * The other vendors' credentials. Every one optional, and every one missing
   * by default: a provider with no key is simply not reachable, and a model
   * routed to it is refused at call time with a code naming the variable to
   * set — not a boot failure, and never a silent fallback to a different
   * vendor's model than the one policy chose.
   *
   * Names are the vendors' own conventional ones so a key pasted from their
   * dashboard lands in the variable their docs mention. `providers.ts` is the
   * table that maps each id to the name below; adding a seventh vendor means
   * an entry there plus a key here.
   */
  GROQ_API_KEY: z.string().min(1).optional(),
  XAI_API_KEY: z.string().min(1).optional(),
  GEMINI_API_KEY: z.string().min(1).optional(),
  DEEPSEEK_API_KEY: z.string().min(1).optional(),
  MOONSHOT_API_KEY: z.string().min(1).optional(),
  OPENROUTER_API_KEY: z.string().min(1).optional(),
  /**
   * The embedding vendors, for `/api/llm/embed` (tier `embed`: a product's
   * hybrid search) only; chat routing never reaches them. Unset => embed
   * answers 503 `embed_not_configured` for a model of that vendor.
   */
  OPENAI_API_KEY: z.string().min(1).optional(),
  VOYAGE_API_KEY: z.string().min(1).optional(),
  /**
   * TypeSafe's key, for Jev behind `/api/llm/classify` (tier `decide`). Not a
   * chat vendor — `/api/llm/complete` can never route to it. Unset ⇒ classify
   * answers `503 provider_not_configured` and nothing else changes.
   */
  TYPESAFE_API_KEY: z.string().min(1).optional(),

  /**
   * The gateway's kill switch. `llm_routing_policy` deliberately has no
   * `enabled` column (see its own doc) — this is the cheapest real substitute
   * for the "how do we turn this off" gap that leaves: flip this var and
   * restart, no rebuild/redeploy required, versus unsetting
   * `ANTHROPIC_API_KEY` and redeploying. Any non-empty value disables the
   * gateway; unset (the default) leaves it live.
   */
  LLM_GATEWAY_DISABLED: z.string().min(1).optional(),

  /**
   * The MCP endpoint's kill switch, in the same shape and for the same reason
   * as `LLM_GATEWAY_DISABLED`: presence-checked (the string `"false"` disables
   * it too), so taking the surface away is one line in `/opt/codefox-auth/.env`
   * plus a restart — not a revert and a redeploy.
   *
   * This is the lever for "a key is loose and I do not yet know which one".
   * Revoking a single key is the narrow tool and lives in the console; this is
   * the one that closes the whole door while you work out which.
   */
  MCP_DISABLED: z.string().min(1).optional(),

  /**
   * Scheduled gateway calls' kill switch (`src/suite-mcp/runner.ts`), in the
   * same presence-checked shape: any non-empty value and a restart, and no
   * scheduled run starts anywhere, and `foxden_schedule` refuses new jobs.
   * Jobs are kept as they are; unset it and each runs once for the time it
   * missed. `MCP_DISABLED` stops runs too.
   */
  SUITE_MCP_SCHEDULER_DISABLED: z.string().min(1).optional(),

  /**
   * How long a key minted for an agent lives, in days.
   * The default for a new agent key; the person minting it may pick
   * another lifetime or none. `0` means new agent keys do not expire by
   * default. Keys minted before this existed have no expiry and keep working.
   */
  AGENT_KEY_TTL_DAYS: z.coerce.number().int().min(0).max(3650).default(90),

  /**
   * How long an access token from the `client_credentials` grant lives, in
   * seconds. Short on purpose: the agent holds a secret and exchanges it for
   * tokens that expire, so a leaked token is a leak of minutes, not months.
   */
  AGENT_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(3600),
  // Comma-separated https origins (e.g. https://pmc.example.com) that a
  // confidential, hand-made OAuth client may name as an exact redirect URI.
  // For a first-party server completing consent for its signed-in user.
  // Unset: only Claude's callbacks and loopback, as before.
  MCP_TRUSTED_REDIRECT_ORIGINS: z.string().min(1).optional(),

  /**
   * Private hosts and ranges the agent-event router may deliver to (an agent on the same box): IPs, CIDRs and
   * host names, comma or space separated. Off while unset. Link-local and cloud metadata addresses are refused
   * whatever it says, and a malformed list stops the process rather than allowing less or more than it says.
   */
  SUITE_EVENTS_PRIVATE_TARGETS: suiteEventsPrivateShape.SUITE_EVENTS_PRIVATE_TARGETS.refine(
    (v) => parsePrivateTargets(v).problems.length === 0,
    { message: "SUITE_EVENTS_PRIVATE_TARGETS takes IPs, CIDRs (/8 to /32, /7 to /128 for IPv6) and host names, never link-local or metadata addresses" },
  ),

  /**
   * Hosted names — `<label>.hosted.codefox.ai` for servers `foxden cloud`
   * rents (`modules/hosted-names`).
   *
   * **All four or none.** `hostedNamesConfig()` returns `null` for any partial
   * set (and for a domain that is not inside the zone), and every
   * `/api/cli/hosted-names` route then answers `503 not_configured` — the CLI
   * falls back to the own-domain path. A key with no domain, or a domain with
   * no key, enables nothing at all.
   *
   * The GoDaddy pair can write every record in `HOSTED_NAMES_DNS_ZONE`; the
   * adapter refuses any name that is not `<label>.<sub>` or `*.<label>.<sub>`,
   * so this process uses it for nothing else. Only Codefox's own deployment
   * sets these.
   */
  HOSTED_NAMES_DOMAIN: z.string().regex(DNS_NAME, "HOSTED_NAMES_DOMAIN must be a lowercase DNS name like hosted.codefox.ai").optional(),
  HOSTED_NAMES_DNS_ZONE: z.string().regex(DNS_NAME, "HOSTED_NAMES_DNS_ZONE must be a lowercase DNS name like codefox.ai").optional(),
  /** A GoDaddy Personal Access Token with only `domains.dns:update` and `domains.domain:read` — use this. */
  GODADDY_PAT: z.string().min(1).optional(),
  /** The classic key pair, a fallback only: it acts for the whole account, and GoDaddy is retiring it in 2026. */
  GODADDY_API_KEY: z.string().min(1).optional(),
  GODADDY_API_SECRET: z.string().min(1).optional(),
  /**
   * Names verified per rolling seven days before new claims answer
   * `503 capacity` (default 8). A box takes up to five certificates, and
   * codefox.ai's whole Let's Encrypt allowance is 50 new ones a week, shared
   * with Codefox's own hosts — raise it only once Let's Encrypt has raised
   * that. `0` pauses new names; releases keep working.
   */
  HOSTED_NAMES_WEEKLY_CAP: z
    .string()
    .regex(/^[0-9]{1,5}$/, "HOSTED_NAMES_WEEKLY_CAP must be a whole number (0 pauses new names)")
    .optional(),
  /**
   * Names live or pending at once before new claims answer `503 capacity`
   * (default 200): each is two records in a zone GoDaddy caps at about 500,
   * which codefox.ai's own records share.
   */
  HOSTED_NAMES_LIVE_CAP: z
    .string()
    .regex(/^[0-9]{1,5}$/, "HOSTED_NAMES_LIVE_CAP must be a whole number")
    .optional(),
  /**
   * Server settings from the console:
   * the unix socket of the control service on this box, and the key each
   * request to it is signed with (64 hex characters, used as written).
   * `foxden console on` writes both and `foxden console off` blanks them; with
   * either unset the console shows server settings and changes none.
   */
  FOXDEN_CONTROL_SOCKET: z.string().startsWith("/", "FOXDEN_CONTROL_SOCKET is an absolute path, written by `foxden console on`").optional(),
  FOXDEN_CONTROL_KEY: z.string().regex(/^[0-9a-f]{64}$/, "FOXDEN_CONTROL_KEY is 64 hex characters, written by `foxden console on`").optional(),
});

const envSchema = envObject.superRefine((value, ctx) => {
  if (value.ADMIN_DEMO_SIGNIN_EMAIL && value.ADMIN_PLAYGROUND !== "on") {
    ctx.addIssue({
      code: "custom",
      path: ["ADMIN_DEMO_SIGNIN_EMAIL"],
      message: "ADMIN_DEMO_SIGNIN_EMAIL signs anybody in as that person, so it needs ADMIN_PLAYGROUND=on beside it; this is not a playground, unset it",
    });
  }
});

export type Env = z.infer<typeof envSchema>;

/** Every key the schema reads: the deploy compose's allowlist must match it. */
export const ENV_KEYS = Object.keys(envObject.shape);

/**
 * Where this console's bug reports go, or `null` when it is not wired.
 *
 * Read by the rail to decide whether to draw the button and by the relay route
 * to sign with. `null` rather than a default: a visible control that 503s reads
 * as broken rather than not-configured — the same reasoning that omits an
 * unreachable product from the app switcher.
 */
export function bugReportDestination(): { origin: string; secret: string } | null {
  return bugIntakeDestination(env() as unknown as Record<string, string | undefined>);
}

let cached: Env | null = null;
/** The resolved environment before parsing — keeps `CODEFOX_APEX`, which the schema does not declare. */
let cachedRaw: Record<string, string | undefined> = {};

export function env(): Env {
  if (cached) return cached;
  // Empty strings mean "unset" — a blank `APP_SECRET=` line in .env must fail
  // validation with "required", not pass a zero-length string to a key
  // derivation (`stripBlanks`). Retired names resolve next, so an old
  // `AUTH_GOOGLE_CLIENT_ID` line lands in `GOOGLE_CLIENT_ID` (both set and
  // different throws). The console reads five peer origins for its dashboard
  // mirror; `withSuiteOrigins` fills any the deployment did not name
  // individually from CODEFOX_APEX, and does nothing when that is unset.
  const { env: resolved, warnings } = applyRetiredKeys(stripBlanks(process.env), "management");
  for (const warning of warnings) console.warn(`[env] ${warning}`);
  const raw = withSuiteOrigins(resolved);
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  cached = parsed.data;
  cachedRaw = raw;
  return cached;
}

/** Test-only: drop the memoized parse so a test can vary process.env. */
export function resetEnvCacheForTests(): void {
  cached = null;
}

/**
 * The console's Google OAuth client, or `null` when SSO is not configured.
 *
 * Returning `null` rather than throwing is what lets the app boot, serve
 * `/api/health` and render an honest "sign-in is not configured" page on a
 * deployment whose credentials have not been pasted in yet. The alternative —
 * a required env var — turns a missing secret into a crash loop, which is a
 * worse way to learn the same thing.
 */
export function googleOidcConfig(): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
} | null {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, APP_ORIGIN } = env();
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) return null;
  return {
    clientId: GOOGLE_CLIENT_ID,
    clientSecret: GOOGLE_CLIENT_SECRET,
    // Must match a redirect URI registered on the OAuth client byte for byte,
    // which is why it is derived from APP_ORIGIN rather than from the incoming
    // request: a request-derived URI follows the Host header, and a Host header
    // is attacker-controlled.
    redirectUri: `${APP_ORIGIN.replace(/\/+$/, "")}/api/auth/google/callback`,
  };
}

/**
 * The console's Microsoft Entra ID registration, or `null` when it is not
 * configured. Same shape and the same redirect rule as `googleOidcConfig()`:
 * derived from APP_ORIGIN, never from a request Host.
 */
export function entraConfig(): EntraConfig | null {
  const credentials = entraCredentials(env());
  if (!credentials) return null;
  return {
    ...credentials,
    redirectUri: `${env().APP_ORIGIN.replace(/\/+$/, "")}/api/auth/entra/callback`,
  };
}

/**
 * The same two clients, for connecting a directory (`modules/directory`)
 * rather than signing in: identical credentials, their own callback. Each must
 * be registered on its client as an extra redirect URI.
 */
export function googleDirectoryConfig(): ReturnType<typeof googleOidcConfig> {
  const config = googleOidcConfig();
  return config && { ...config, redirectUri: directoryCallback("google") };
}

export function entraDirectoryConfig(): EntraConfig | null {
  const config = entraConfig();
  return config && { ...config, redirectUri: directoryCallback("entra") };
}

function directoryCallback(provider: "google" | "entra"): string {
  return `${env().APP_ORIGIN.replace(/\/+$/, "")}/api/directory/${provider}/callback`;
}

/**
 * Mail delivery for the email sign-in fallback, or `null` when it is off.
 *
 * `null` is a complete answer, not a degraded one: with no way to deliver a
 * link there is no email sign-in, the form is not rendered, and both routes
 * refuse. The alternative — rendering a form that silently drops every
 * request — teaches an administrator that email sign-in is broken rather than
 * that it is unconfigured.
 */
export function emailSignInConfig(): {
  apiKey: string;
  from: string;
  origin: string;
} | null {
  const { RESEND_API_KEY, RESEND_FROM_EMAIL, APP_ORIGIN } = env();
  // Explicit wins; otherwise `Codefox Management <admin@<apex>>`. No apex, no
  // sender — the same "unset" as before.
  const from = senderAddress("admin", cachedRaw, RESEND_FROM_EMAIL, "Codefox Management");
  if (!RESEND_API_KEY || !from) return null;
  return {
    apiKey: RESEND_API_KEY,
    from,
    // Derived from APP_ORIGIN, never from the incoming request. The link in the
    // mail is a credential; building it from a Host header would let anyone who
    // can set that header have the console mail a working sign-in link pointing
    // at a host of their choosing.
    origin: APP_ORIGIN.replace(/\/+$/, ""),
  };
}

export interface HostedNamesConfig {
  /** `hosted.codefox.ai` — every label lives directly under it. */
  domain: string;
  /** `codefox.ai` — the zone GoDaddy holds. */
  zone: string;
  /** `hosted` — the domain relative to the zone, the records' parent. */
  sub: string;
  credential: { pat: string } | { apiKey: string; apiSecret: string };
  weeklyCap: number;
  liveCap: number;
}

export const DEFAULT_HOSTED_NAMES_WEEKLY_CAP = 8;
export const DEFAULT_HOSTED_NAMES_LIVE_CAP = 200;
const hostedNamesWarned = new Set<string>();

/**
 * Hosted names' configuration, or `null` when they are off — the routes answer
 * `503 not_configured` and nothing is fetched or written.
 *
 * All-or-nothing: a partial set is off, not half on, and says which keys are
 * missing (never a value) once per process. So is a domain outside its zone,
 * which would otherwise send record names for one zone to another's API.
 */
export function hostedNamesConfig(): HostedNamesConfig | null {
  const parsed = env();
  // The domain, the zone and one credential: GODADDY_PAT, or (fallback) the whole classic pair.
  const credential = parsed.GODADDY_PAT
    ? { pat: parsed.GODADDY_PAT }
    : parsed.GODADDY_API_KEY && parsed.GODADDY_API_SECRET
      ? { apiKey: parsed.GODADDY_API_KEY, apiSecret: parsed.GODADDY_API_SECRET }
      : null;
  const missing = [
    ...(["HOSTED_NAMES_DOMAIN", "HOSTED_NAMES_DNS_ZONE"] as const).filter((key) => !parsed[key]),
    ...(credential ? [] : ["GODADDY_PAT"]),
  ];
  const anySet = ["HOSTED_NAMES_DOMAIN", "HOSTED_NAMES_DNS_ZONE", "GODADDY_PAT", "GODADDY_API_KEY", "GODADDY_API_SECRET"].some(
    (key) => parsed[key as keyof typeof parsed],
  );
  if (!anySet) return null;
  if (missing.length > 0 || !credential) {
    warnHostedNamesOnce(`hosted names are OFF: ${missing.join(", ")} unset (the domain, the zone and GODADDY_PAT, or none)`);
    return null;
  }
  const domain = parsed.HOSTED_NAMES_DOMAIN!;
  const zone = parsed.HOSTED_NAMES_DNS_ZONE!;
  if (!domain.endsWith(`.${zone}`)) {
    warnHostedNamesOnce("hosted names are OFF: HOSTED_NAMES_DOMAIN is not inside HOSTED_NAMES_DNS_ZONE");
    return null;
  }
  return {
    domain,
    zone,
    sub: domain.slice(0, -(zone.length + 1)),
    credential,
    liveCap: parsed.HOSTED_NAMES_LIVE_CAP === undefined ? DEFAULT_HOSTED_NAMES_LIVE_CAP : Number(parsed.HOSTED_NAMES_LIVE_CAP),
    weeklyCap:
      parsed.HOSTED_NAMES_WEEKLY_CAP === undefined
        ? DEFAULT_HOSTED_NAMES_WEEKLY_CAP
        : Number(parsed.HOSTED_NAMES_WEEKLY_CAP),
  };
}

function warnHostedNamesOnce(message: string): void {
  if (hostedNamesWarned.has(message)) return;
  hostedNamesWarned.add(message);
  console.warn(`[env] ${message}`);
}

/** The consumers that hold a feed secret. `management` is this console and reads its own tables. */
const FEED_APPS = ["recall", "fennec", "corsac", "pampas", "pulse", "communications", "cape", "library"] as const;
type FeedApp = (typeof FEED_APPS)[number];

function isFeedApp(app: string): app is FeedApp {
  return (FEED_APPS as readonly string[]).includes(app);
}

/**
 * Every secret that authenticates one consumer — the explicit `FEED_SECRET_<APP>`
 * first, when set, then the one derived from `CODEFOX_BOX_KEY` — or `[]` when
 * the link to that app is off.
 *
 * Keyed per app on purpose — see the note on `FEED_SECRET_*`: derivation keeps
 * that, since each app's purpose string differs. `management` has no secret and
 * never will from here: the console reads its own database directly, so the
 * endpoints refuse it rather than falling through to another app's key.
 *
 * The derived secret exists only where `suiteLink` grants it — the box key set
 * and both this console and the app listed in `CODEFOX_SUITE` — so an apex or a
 * key alone opens nothing. Either way the app's origin must resolve: a
 * deployment that cannot name a product does not hold a credential for it.
 *
 * **Both, while both exist.** A product moves from the copied value to the
 * derived one on its own deploy, so the console cannot pick for it; accepting
 * either lets the five products rotate one at a time, after which the
 * `FEED_SECRET_*` lines go.
 */
export function feedSecretsFor(app: string): string[] {
  if (!isFeedApp(app)) return [];
  env();
  const purpose = `feed:${app}`;
  const link = suiteLink(purpose, "management", cachedRaw);
  if (!link?.origin) return [];
  if (link.source === "derived") return [link.secret];
  // Explicit wins for signing; ask again without it for the derived half.
  const derived = suiteLink(purpose, "management", { ...cachedRaw, [`FEED_SECRET_${app.toUpperCase()}`]: undefined });
  return derived && derived.secret !== link.secret ? [link.secret, derived.secret] : [link.secret];
}

/**
 * The secret this console SIGNS with for one consumer: the explicit value while
 * one is set (that is what the product still holds), otherwise the derived one.
 */
export function feedSecretFor(app: string): string | null {
  return feedSecretsFor(app)[0] ?? null;
}

/**
 * Whether `header` is a valid signature of `payload` under any of the app's
 * secrets. Every candidate is checked — no early exit — and each comparison is
 * `timingSafeEqual`, so the response time does not say which secret matched.
 */
export function verifyFeedSignature(app: string, payload: string, header: string | null): boolean {
  return feedSecretSigning(app, payload, header) !== null;
}

/**
 * The secret, of the app's, that `header` signs `payload` with; null when none does. The same constant-time walk as
 * `verifyFeedSignature`. A suite product's own event subscription signs its deliveries with a key derived from the
 * secret the product holds now, which is the one that verified its ask, not necessarily the one this console signs with.
 */
export function feedSecretSigning(app: string, payload: string, header: string | null): string | null {
  let matched: string | null = null;
  for (const secret of feedSecretsFor(app)) {
    if (verifySignature(payload, secret, header)) matched ??= secret;
  }
  return matched;
}

/**
 * The gateway's own provider credential, or `null` when the gateway has not
 * been configured on this deployment.
 *
 * `null` is a complete answer, matching `googleOidcConfig()`/
 * `emailSignInConfig()`: the LLM route reads this once per request and
 * refuses with a coded `gateway_not_configured` rather than reaching the
 * provider with an undefined key. Nothing here throws — the module can be
 * imported at build time on a placeholder-only environment.
 */
export interface ProviderCredentials {
  apiKey: string;
  baseUrl: string;
}

/**
 * The credential and endpoint for one model vendor, or `null` when this
 * deployment cannot reach it.
 *
 * `null` covers three cases the caller does not need to tell apart: the kill
 * switch is on, the key is unset, or the id names no provider we know. All
 * three mean the same thing to the route — refuse, with a code — and
 * collapsing them here keeps the "is it configured" question one call rather
 * than three checks a future call site could get partially right.
 *
 * The kill switch is checked FIRST and applies to every vendor, which is what
 * makes it the estate-wide lever rather than an Anthropic one.
 */
export function providerCredentials(
  id: string,
  /**
   * Keys an owner pasted on the AI gateway page, decrypted for this request
   * (`loadStoredProviderKeys` in `modules/llm/keys.ts`). A pasted key is read
   * before the vendor's env key, so pasting one needs no restart; the kill
   * switch still comes first.
   */
  stored?: ReadonlyMap<string, string>,
): ProviderCredentials | null {
  const spec = providerSpec(id);
  if (!spec) return null;

  const parsed = env() as unknown as Record<string, string | undefined>;
  if (parsed.LLM_GATEWAY_DISABLED) return null;

  const apiKey = stored?.get(spec.id) || parsed[spec.apiKeyEnvVar];
  if (!apiKey) return null;

  const override = spec.baseUrlEnvVar ? parsed[spec.baseUrlEnvVar] : undefined;
  return {
    apiKey,
    baseUrl: (override ?? spec.defaultBaseUrl).replace(/\/+$/, ""),
  };
}

/** Whether the kill switch is on, for the console to say so beside the keys. */
export function llmGatewayKillSwitch(): boolean {
  return Boolean((env() as unknown as Record<string, string | undefined>).LLM_GATEWAY_DISABLED);
}

/** The vendors whose env key is set, kill switch or not: what the Keys card lists as "from <VAR>". Names only. */
export function providerEnvKeys(): string[] {
  const parsed = env() as unknown as Record<string, string | undefined>;
  return PROVIDER_IDS.filter((id) => Boolean(parsed[providerSpec(id)!.apiKeyEnvVar]));
}

/** Every vendor this deployment holds a usable key for. */
export function configuredProviders(stored?: ReadonlyMap<string, string>): string[] {
  return PROVIDER_IDS.filter((id) => providerCredentials(id, stored) !== null);
}

/**
 * Whether the LLM gateway is live on this deployment — derived, not its own
 * env var, so there is no way to set `LLM_GATEWAY_ENABLED=true` with no key
 * and have the route believe it can serve traffic. Consulted by the console
 * (to render the usage page's "not configured" state) and nowhere on a path
 * that can fail closed on its own.
 *
 * **At least one vendor**, not Anthropic specifically: an estate running
 * entirely on Gemini and Groq has a working gateway, and reporting it as off
 * because one particular vendor's key is unset would be wrong. Also derived
 * through the kill switch, which zeroes every vendor at once.
 */
export function llmGatewayEnabled(stored?: ReadonlyMap<string, string>): boolean {
  return configuredProviders(stored).length > 0;
}
