import { z } from "zod/v3";
import { centralDirectory, peopleFromAdminIssues, type CentralDirectory } from "@codefox/shared/access";
import type { EntraConfig } from "@codefox/shared/auth/entra.ts";
import { codefoxConfigFromEnv } from "@codefox/shared/auth/codefox-client.ts";
import type { FilingSource } from "@codefox/shared/contracts/library-filing.ts";
import type { GoogleOidcConfig } from "@codefox/shared/auth/oidc.ts";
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
  isPlaceholderSecret,
  libraryArcticShape,
  libraryCapeShape,
  libraryCorsacShape,
  libraryFennecShape,
  EMAIL_BACKENDS,
  emailBackendIssues,
  inferEmailBackend,
  pairedPeer,
  peopleManagedByShape,
  resendShape,
  optionalSignInDomainsShape,
  stripBlanks,
  withSuiteOrigins,
} from "@codefox/shared/env";
import { alertThresholdsShape } from "@/lib/ops/alerts";
import { LIBRARY_APP_ID } from "@/lib/suite/app";
import { suiteLink } from "@codefox/shared/env/suite.ts";
import { filesLinkPurpose, type LibraryObjectApp } from "@codefox/shared/storage/library-apps.ts";

/** An IANA time zone, UTC unless set: one `Intl` accepts. */
function timeZone(key: string) {
  return z
    .string()
    .default("UTC")
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat("en-GB", { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }, `${key} is an IANA time zone, such as Europe/London`);
}

/**
 * Library's environment, parsed once on first use. The half every product shares (the session secret,
 * the sign-in doors and domains, the first owner, the access feed, the bug intake) is spread in from
 * `@codefox/shared/env`, never declared here: a product never declares a policed key itself. Every
 * integration is off until its own variable is set, and an
 * apex (`CODEFOX_APEX`) only ever supplies an origin, never the switch.
 */
const schema = z.object({
  NODE_ENV: z.string().optional(),
  DATABASE_URL: z.string().min(1),
  /** This instance's own origin: every redirect and every OAuth redirect URI is built on it, never on a request's Host. */
  BASE_URL: z.string().url(),
  ...appSecretShape,
  /**
   * The password first boot's key (`/setup`, only when no door proves an address): with it set, only the
   * same string opens it. Without it, a dev box or a test opens it freely and production not at all.
   */
  LIBRARY_SETUP_TOKEN: z.string().min(16).optional(),
  /** `off` refuses new share links and new room links (the public demo suite); existing ones keep serving. Read by lib/shares/public-links.ts. */
  LIBRARY_PUBLIC_LINKS: z.string().optional(),
  /**
   * Sign-in through Foxden Admin: Admin's origin as the assertion issuer. Set, the direct Google and
   * Microsoft doors go dark (`signInMethods`); the password door stays. Distinct from
   * `CODEFOX_AUTH_ORIGIN` (the access feed), as in every product: that is entitlements, this is login.
   */
  CODEFOX_AUTH_ISSUER: z.string().url().optional(),
  ...googleOAuthShape,
  ...entraOAuthShape,
  // `foxden init` leaves it to the operator, so unset is an empty list: Google
  // and Microsoft admit nobody by domain, never codefox.ai (its old default).
  ...optionalSignInDomainsShape,
  ...firstOwnerShape,
  ...accessFeedShape,
  /**
   * Who manages Library's people: `library` (blank; Settings > People, as always) or `admin`, where Codefox
   * Admin is the master: the role it grants becomes the person's at each sign-in and on the lane's fold, and
   * Library's own doors to roles, switching off and adding people refuse (lib/people/from-admin.ts). `admin`
   * needs Admin connected and ACCESS_ENFORCEMENT=enforce, or boot refuses.
   */
  ...peopleManagedByShape("library"),
  ...bugIntakeShape,
  /**
   * Where browsers reach the collab service (`ws://` or `wss://`, ending `/collab`), when it is not
   * `/collab` on this origin. Deployed, leave it unset: the box's nginx proxies `/collab` on the
   * app's own origin to the collab service (deploy/nginx-library.conf). In dev and tests
   * nothing proxies, so it names the service's own port: `ws://127.0.0.1:3481/collab`.
   */
  COLLAB_URL: z
    .string()
    .url()
    .refine((u) => /^wss?:$/.test(new URL(u).protocol), "COLLAB_URL is a ws:// or wss:// URL")
    .optional(),
  // The file store (§5.1, §15.1): a directory on a volume, unless the four S3 keys name a bucket on any
  // S3-compatible store (AWS, R2, MinIO...), reached path-style at the endpoint. The directory is also
  // where an S3 upload is spooled while it is hashed, so it is needed either way.
  LIBRARY_FILES_DIR: z.string().min(1).default(".data/files"),
  LIBRARY_S3_ENDPOINT: z.string().url().optional(),
  LIBRARY_S3_BUCKET: z.string().min(1).optional(),
  LIBRARY_S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  LIBRARY_S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  LIBRARY_S3_REGION: z.string().min(1).default("us-east-1"),
  // Mirrored spaces (§5.7): each mirror's bare clone of its repository, kept between runs so a push
  // fetches only what is new. A volume beside the file store; the extractor alone reads and writes it.
  LIBRARY_MIRROR_DIR: z.string().min(1).default(".data/mirrors"),
  // The Suite guide (§5.7, lib/suite-guide/guide.ts): on in .env.prod.example, so a new install has it; unset is off, so
  // an upgrade switches nothing on. The extractor keeps the guide's repository and makes each organisation's space.
  LIBRARY_SUITE_GUIDE: z.enum(["on", "off"]).optional(),
  // Limits (§15.4), each an operator setting: the largest file one version holds, and how many files
  // the extractor reads at once (default 2 per CPU, queued beyond).
  LIBRARY_MAX_FILE_MB: z.coerce.number().int().positive().default(500),
  // The most text one doc holds, in MB (fractions allowed): a write over it is refused, and live editing
  // allows a doc's stored log eight times it and one collab message four times it (lib/write/doc.ts).
  LIBRARY_MAX_DOC_MB: z.coerce.number().positive().default(2),
  LIBRARY_EXTRACT_CONCURRENCY: z.coerce.number().int().positive().optional(),
  // How long a blob must stay unreferenced before the sweeper deletes its bytes (§15.3 rule 2). The
  // default, 35 days, outlasts deploy/backup.sh's longest-kept dump (14 days by default) and every
  // snapshot the updater rolls back to (taken at the update it undoes), so no dump or snapshot
  // Library can restore refers to bytes that are gone. Raise it with BACKUP_KEEP_DAYS.
  LIBRARY_BLOB_RETENTION_DAYS: z.coerce.number().int().positive().default(35),
  // The upload quota of a space that has none of its own (§15.4, §19), in MB: an admin may set a
  // space's own in its settings or over MCP. 0 is no quota. What counts is lib/files/quota.ts.
  LIBRARY_SPACE_QUOTA_MB: z.coerce.number().int().nonnegative().default(10_240),
  // How long the job queue keeps the write path's events (which nothing consumes in phase 1) and
  // finished jobs, in days, before the extractor's sweep deletes them (lib/ops/outbox.ts).
  LIBRARY_OUTBOX_RETENTION_DAYS: z.coerce.number().int().positive().default(30),
  // How long a mirror's webhook delivery ids are kept to refuse a replay, in days; a push older than
  // this by its own time is refused too, so an id is never pruned while its delivery could return
  // (lib/mirror/webhook.ts).
  LIBRARY_MIRROR_DELIVERY_RETENTION_DAYS: z.coerce.number().int().positive().default(30),
  // The graph (§7.4, §15.4): past this many pages in view it draws branches of the tree folded into
  // clusters, opened on a click, rather than every page at once.
  LIBRARY_GRAPH_CLUSTER_AT: z.coerce.number().int().positive().default(5000),
  /**
   * The collab service's `/metrics`, where the app reads edit acknowledgement for `/api/ops/metrics`
   * (§15.5). Set by the deploy's compose file (`http://collab:3481/metrics`); unset, it is not measured.
   */
  COLLAB_METRICS_URL: z.string().url().optional(),
  // The thresholds on what is measured (§15.5), each an operator setting with a default: lib/ops/alerts.ts.
  ...alertThresholdsShape,
  // The commit the image was built from (`--build-arg GIT_SHA`), reported by both health endpoints
  // so the updater can tell the new build is the one serving. Unset on a local build.
  GIT_SHA: z.string().optional(),

  // ---- Phase 2 (design §10, §11, §14): each integration is off until its own keys are set. An apex fills
  // FENNEC_ORIGIN and CORSAC_ORIGIN, never the key or secret that switches either on.
  /**
   * The rooms' own origin (§11.3's custom domain, e.g. https://rooms.example.com). Set, it serves `/r/**`
   * (and `/_next/static/**`) and nothing else, and the app's origin redirects `/r/**` there (proxy.ts).
   * Unset, `/r/**` is served on BASE_URL. Its host must not be BASE_URL's: cookies do not keep ports apart.
   */
  LIBRARY_ROOMS_ORIGIN: z
    .string()
    .url()
    .refine((u) => /^https?:$/.test(new URL(u).protocol) && /^\/?$/.test(new URL(u).pathname) && !new URL(u).search && !new URL(u).hash, "LIBRARY_ROOMS_ORIGIN is an origin, such as https://rooms.example.com, with no path")
    .optional(),
  /** The renderer service (§10's PDFs), e.g. http://renderer:3482. Unset, nothing exports to PDF. */
  LIBRARY_RENDERER_URL: z.string().url().optional(),
  // Email (§9, §11.3) through Resend: the key and the address mail is sent from, both or neither.
  ...resendShape,
  LIBRARY_EMAIL_FROM: z.string().min(3).optional(),
  // Mail by SMTP, as the suite's transport offers it (build phase §10.3; lib/outsiders/smtp.ts). These are
  // `emailShape`'s other two keys, declared without its default of `none`: an .env written before them, with
  // Resend's keys and no EMAIL_BACKEND, must keep sending through Resend. The backend is `inferEmailBackend`'s.
  EMAIL_BACKEND: z.enum(EMAIL_BACKENDS).optional(),
  SMTP_URL: z.string().min(1).optional(),
  /** Declared so zod keeps the value `withSuiteOrigins` filled in; LIBRARY_FENNEC_SECRET is the switch. */
  FENNEC_ORIGIN: z.string().url().optional(),
  ...libraryFennecShape,
  /** Corsac (§11.4's signing step), reached as the organisation's service identity with this key. */
  CORSAC_ORIGIN: z.string().url().optional(),
  CORSAC_API_KEY: z.string().min(1).optional(),
  /** The secret Corsac signs its webhooks with (Settings, Webhooks there): Corsac's events reach Library only with it. */
  CORSAC_WEBHOOK_SECRET: z
    .string()
    .min(16, "CORSAC_WEBHOOK_SECRET must be at least 16 characters")
    .refine((v) => !isPlaceholderSecret(v), "CORSAC_WEBHOOK_SECRET is a placeholder, not a secret")
    .optional(),
  // How many times the delivery lane (lib/outbox/worker.ts) tries a delivery before it gives up, waiting
  // 2^n minutes after the nth: 12 is about 2.8 days, so a peer down over a weekend still gets it.
  LIBRARY_DELIVERY_ATTEMPTS: z.coerce.number().int().positive().default(12),
  // Artifacts (§10). An image an artifact uses is written into its page up to this many
  // KB, and streamed from the media route above it (video and audio always are): a phone takes a page
  // with a few small images inlined, not one with every photo in it.
  LIBRARY_ARTIFACT_INLINE_KB: z.coerce.number().int().nonnegative().default(256),
  // The most files one artifact holds (its HTML and every asset); together they are held to LIBRARY_MAX_FILE_MB.
  LIBRARY_ARTIFACT_MAX_FILES: z.coerce.number().int().positive().default(500),
  // How long a frame link works before its one use, in seconds: the page asks for it as it draws the frame.
  LIBRARY_FRAME_TOKEN_SECONDS: z.coerce.number().int().positive().default(120),
  // How long a frame's media links keep working, in hours: as long as someone might keep a deck open and
  // play its video. Each request is decided again, so a reader who lost access is refused at once.
  LIBRARY_MEDIA_TOKEN_HOURS: z.coerce.number().int().positive().default(12),
  // PDF export (§10), once LIBRARY_RENDERER_URL is set. A render's deadline in seconds:
  // past it the renderer kills the browser and the PDF is refused (an endless script, a document too big).
  LIBRARY_RENDER_TIMEOUT_SECONDS: z.coerce.number().int().positive().max(900).default(60),
  // The most pages one PDF may have: a longer document is refused, counted after printing.
  LIBRARY_RENDER_MAX_PAGES: z.coerce.number().int().positive().default(500),
  // The most a page sent to the renderer may weigh, in MB, with its images written in. The renderer's
  // compose service takes the same number, so neither refuses what the other sends.
  LIBRARY_RENDER_MAX_MB: z.coerce.number().int().positive().default(50),
  // The largest logo an organisation's brand may carry (Settings, Brand), in KB.
  LIBRARY_BRAND_LOGO_KB: z.coerce.number().int().positive().default(512),
  // Shares (§8.4), each an operator setting. A code sent to verify an address: how many
  // minutes it works and how many wrong entries it takes. How many codes one address, and one link, may
  // be sent in an hour; how many wrong passwords one link takes in an hour; how many hours an outsider's
  // visit lasts before a password or a code is asked again; and the days a new link lasts unless its
  // sharer says otherwise (0: no expiry unless they set one).
  LIBRARY_VERIFY_CODE_MINUTES: z.coerce.number().int().positive().default(10),
  LIBRARY_VERIFY_CODE_TRIES: z.coerce.number().int().positive().default(5),
  LIBRARY_VERIFY_CODES_PER_ADDRESS: z.coerce.number().int().positive().default(5),
  LIBRARY_VERIFY_CODES_PER_LINK: z.coerce.number().int().positive().default(20),
  LIBRARY_SHARE_PASSWORD_TRIES: z.coerce.number().int().positive().default(10),
  LIBRARY_SHARE_VISIT_HOURS: z.coerce.number().int().positive().default(12),
  LIBRARY_SHARE_EXPIRY_DAYS: z.coerce.number().int().nonnegative().default(30),
  // Room visits and their alerts, each an operator setting; the defaults are the old data
  // room's. How many seconds of reading make a visit count as an open (before it, nothing about the visit
  // goes to anyone, so a link scanner is not a reader); how recent a beat must be for "reading now"; how
  // often a visit's inbox entry is rewritten with its progress while it is read; how many calls one link
  // may make a minute and how many questions it may send an hour; and how stale an alert may be when the
  // lane first tries it (one waiting longer, because the lane was off, is not sent late as if it were news).
  LIBRARY_ROOM_ALERT_AFTER_SECONDS: z.coerce.number().int().positive().default(10),
  LIBRARY_ROOM_READING_NOW_SECONDS: z.coerce.number().int().positive().default(45),
  LIBRARY_ROOM_PROGRESS_MINUTES: z.coerce.number().int().positive().default(3),
  LIBRARY_ROOM_CALLS_PER_MINUTE: z.coerce.number().int().positive().default(120),
  LIBRARY_ROOM_QUESTIONS_PER_HOUR: z.coerce.number().int().positive().default(10),
  LIBRARY_ROOM_ALERT_STALE_HOURS: z.coerce.number().int().positive().default(24),
  /** The time zone room alerts write their times in (mail, Slack and a visit's summary have no browser to ask). */
  LIBRARY_ROOM_TIME_ZONE: timeZone("LIBRARY_ROOM_TIME_ZONE"),
  /**
   * A Slack bot token (chat:write) for room alerts. Off by default: with it set, a room whose owner names
   * a channel on its settings also sends its alerts there; without both, nothing goes to Slack.
   */
  SLACK_BOT_TOKEN: z.string().min(1).optional(),
  /**
   * The Slack app's signing secret, for the requests Slack sends `/api/slack/events`. With it and `SLACK_BOT_TOKEN`
   * (which then also holds `links:read` and `links:write`), a company-wide page's link pasted in Slack unfurls into a
   * card (lib/integrations/slack/unfurl.ts); without both, the route answers 404 and Slack shows its own preview.
   */
  SLACK_SIGNING_SECRET: z.string().min(1).optional(),
  // The gate (§11.4), for a step whose state a source outside Library holds (Corsac, Fennec):
  // how often, in minutes, the delivery lane reconciles each one with its source (a confirmation older than
  // this is a gap, which a visitor's view closes by asking the source itself), and the milliseconds a
  // source has to answer, on that schedule and before a gated item, before it counts as unreachable.
  LIBRARY_GATE_RECONCILE_MINUTES: z.coerce.number().int().positive().default(15),
  LIBRARY_GATE_RECONCILE_BUDGET_MS: z.coerce.number().int().positive().default(3000),

  // ---- Phase 3, working together (design §6.7, §6.8, §7.2, §9). Each is a limit or a default
  // an install may want otherwise; none switches anything on. `togetherSettings()` reads them.
  // The longest comment, in characters, and how many people one comment may mention.
  LIBRARY_COMMENT_MAX_CHARS: z.coerce.number().int().positive().default(10_000),
  LIBRARY_MENTIONS_PER_COMMENT: z.coerce.number().int().positive().default(20),
  // Open threads one page holds: every version cut re-anchors them under the page lock, so this bounds it.
  LIBRARY_THREADS_PER_PAGE: z.coerce.number().int().positive().default(1000),
  // Open proposals one page holds, and the days after which a closed one's text is removed and its record
  // kept (0: kept for good).
  LIBRARY_OPEN_PROPOSALS_PER_PAGE: z.coerce.number().int().positive().default(50),
  LIBRARY_CLOSED_PROPOSAL_DAYS: z.coerce.number().int().nonnegative().default(0),
  // An organisation's digest hour (0 to 23) and time zone until an admin sets its own.
  LIBRARY_DIGEST_HOUR: z.coerce.number().int().min(0).max(23).default(8),
  LIBRARY_DEFAULT_TIME_ZONE: timeZone("LIBRARY_DEFAULT_TIME_ZONE"),
  // A notice's mail first tried more than this many hours after it happened (the lane was off) is dropped
  // rather than sent late as news; and how many days an inbox entry is kept.
  LIBRARY_NOTICE_STALE_HOURS: z.coerce.number().int().positive().default(24),
  LIBRARY_INBOX_RETENTION_DAYS: z.coerce.number().int().positive().default(180),
  // One credential's writes with no gap longer than this, in minutes, are one AI session when its client
  // names none (the codefox gateway, a client that drops the header).
  LIBRARY_AI_SESSION_IDLE_MINUTES: z.coerce.number().int().positive().default(30),
  // Pages one "revert this AI session" call works through before it answers "carry on".
  LIBRARY_REVERT_PAGES_PER_CALL: z.coerce.number().int().positive().default(200),
  // Pages one "new from template" may copy.
  LIBRARY_TEMPLATE_MAX_PAGES: z.coerce.number().int().positive().default(200),

  // ---- Phase 4, the graph, Ask and the suite. AI follows the suite's one rule
  // (AGENTS.md, @codefox/shared/ai/mode.ts): with Foxden Admin connected (CODEFOX_AUTH_ORIGIN, or the apex, and
  // CODEFOX_AUTH_FEED_SECRET) every call goes through Admin's gateway by tier; without it, AI is off. No AI key or
  // model is read here; a retired one left in .env is named at boot.
  // Ask (design §13.2), each a limit an install may want otherwise: the pages one answer may read, the longest
  // passage taken from one page and all passages together, in characters, the most tokens an answer may take, one
  // person's asks a minute (a rate, never a budget), and the days the ids-only log of answers is kept.
  LIBRARY_ASK_PAGES: z.coerce.number().int().positive().default(8),
  LIBRARY_ASK_PASSAGE_CHARS: z.coerce.number().int().positive().default(2000),
  LIBRARY_ASK_CONTEXT_CHARS: z.coerce.number().int().positive().default(24_000),
  LIBRARY_ASK_ANSWER_TOKENS: z.coerce.number().int().positive().default(4000),
  // The most tokens a whole page written by AI may take (a page's first draft, a room's front page): its own ceiling,
  // because a page is longer than an answer, and under the 8192 Admin's gateway allows a `best` call by default.
  LIBRARY_ASK_PAGE_TOKENS: z.coerce.number().int().positive().default(8000),
  LIBRARY_ASK_PER_MINUTE: z.coerce.number().int().positive().default(6),
  LIBRARY_ASK_LOG_DAYS: z.coerce.number().int().positive().default(90),
  /** Arctic's origin, declared as FENNEC_ORIGIN is so zod keeps what `withSuiteOrigins` fills in. Arctic's links need an admin's switch too. */
  RECALL_ORIGIN: z.string().url().optional(),
  // The Corsac door's pair secret (rooms by reference): Corsac's signed documents reach a room only with it.
  ...libraryCorsacShape,
  // The suite graph (§7.6): how long each call to Admin or a product may take, in milliseconds (no answer counts as
  // no), and the most records one view asks one product about.
  LIBRARY_SUITE_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  LIBRARY_SUITE_REFS_PER_VIEW: z.coerce.number().int().positive().default(2000),

  // ---- Hybrid search (design §13.1, 0052): keyword ranking and meaning, merged. Its embeddings follow the same rule
  // as Ask's chat: through Foxden Admin's gateway when it is connected (its embed tier chooses the model), else off.
  // An admin switches it on or off on Settings; it also needs pgvector in the database.
  // How alike a page must be, by cosine similarity (0 to 1), to be found by meaning alone, with no keyword in it.
  // It depends on the model; raise it if meaning-only results look unrelated.
  LIBRARY_HYBRID_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.3),
  // The brain's listener (B2): the Arctic pair's secret, the same on Arctic's box. Unset, no call reaches Library.
  ...libraryArcticShape,
  // Phone calls (H14): Cape's origin (declared so zod keeps what `withSuiteOrigins` fills in) and the
  // Cape pair's secret, the same on Cape's box, which Library signs its reads of a call's notes with. Unset, none is read.
  CAPE_ORIGIN: z.string().url().optional(),
  ...libraryCapeShape,
});

export type Env = z.infer<typeof schema>;

/** Every key this schema reads (the compose file's list follows it). */
export const ENV_KEYS = Object.keys(schema.shape);

/** The S3 store's settings when all four are set; none set is the volume; some but not all is refused at boot. */
export function s3Config(e: Env = env()): { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string; region: string } | null {
  const set = [e.LIBRARY_S3_ENDPOINT, e.LIBRARY_S3_BUCKET, e.LIBRARY_S3_ACCESS_KEY_ID, e.LIBRARY_S3_SECRET_ACCESS_KEY];
  if (set.every((v) => !v)) return null;
  if (!set.every(Boolean)) throw new Error("The S3 file store needs all four of LIBRARY_S3_ENDPOINT, LIBRARY_S3_BUCKET, LIBRARY_S3_ACCESS_KEY_ID and LIBRARY_S3_SECRET_ACCESS_KEY.");
  return { endpoint: e.LIBRARY_S3_ENDPOINT!, bucket: e.LIBRARY_S3_BUCKET!, accessKeyId: e.LIBRARY_S3_ACCESS_KEY_ID!, secretAccessKey: e.LIBRARY_S3_SECRET_ACCESS_KEY!, region: e.LIBRARY_S3_REGION };
}

/**
 * Blank is unset (compose passes `${VAR:-}` as ""), then the suite origins are filled from an apex. What
 * one key cannot say alone is refused here too: a half-set pair, or a rooms host that would share cookies.
 */
export function parseEnv(raw: Record<string, string | undefined>): Env {
  const e = schema.parse(withSuiteOrigins(stripBlanks(raw)));
  const mail = inferEmailBackend(e as unknown as Record<string, string | undefined>);
  const mailIssues = emailBackendIssues({ ...e, EMAIL_BACKEND: mail });
  if (mailIssues.length) throw new Error(mailIssues.join(" "));
  // EMAIL_BACKEND=none says mail is off, whatever else is set; otherwise a sender needs a way to send, and the reverse.
  if (e.EMAIL_BACKEND !== "none" && (mail !== "none") !== Boolean(e.LIBRARY_EMAIL_FROM))
    throw new Error("Email needs both RESEND_API_KEY and LIBRARY_EMAIL_FROM (the address mail is sent from), or SMTP_URL in place of the key, or none of them.");
  if (e.LIBRARY_ROOMS_ORIGIN && new URL(e.LIBRARY_ROOMS_ORIGIN).hostname === new URL(e.BASE_URL).hostname)
    throw new Error("LIBRARY_ROOMS_ORIGIN must be another host than BASE_URL's: a browser sends one host's cookies to every port on it.");
  const people = peopleFromAdminIssues(e);
  if (people) throw new Error(people);
  if (e.LIBRARY_ASK_PASSAGE_CHARS > e.LIBRARY_ASK_CONTEXT_CHARS)
    throw new Error("LIBRARY_ASK_PASSAGE_CHARS is longer than LIBRARY_ASK_CONTEXT_CHARS: one passage could never fit in what an answer may read.");
  return e;
}

/** The AI service Library calls (Ask, phase 4, the brain): chat, through Admin's gateway. */
export const LIBRARY_AI = { service: "chat" } as const;

/** Hybrid search's embeddings (0052), through Admin's gateway like chat. */
export const LIBRARY_EMBED = { service: "embed" } as const;

/**
 * Connected to Foxden Admin: its origin (`CODEFOX_AUTH_ORIGIN`, or `admin.<CODEFOX_APEX>`) and Library's feed
 * secret, which Admin accepts as `FEED_SECRET_LIBRARY` for the access feed and the AI gateway alike.
 */
export function adminConnected(e: Pick<Env, "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET">): boolean {
  return Boolean(e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET);
}

/** The Arctic pair's secret (the brain's listener, B2), or null while it is unset: then no call reaches Library. */
export function arcticSecret(e: Env = env()): string | null {
  return e.LIBRARY_ARCTIC_SECRET ?? null;
}

/**
 * Arctic, as the brain reaches it (H3: which calls it sends, and loading past calls), or null: its origin
 * (`RECALL_ORIGIN`, or the apex) and the same pair secret, which signs both directions. An apex alone reaches nothing.
 */
export function arcticPeer(e: Env = env()): { origin: string; secret: string } | null {
  return pairedPeer("recall", "LIBRARY_ARCTIC_SECRET", e as unknown as Record<string, string | undefined>);
}

/**
 * Cape, as the brain reads a phone call's notes from it (H14, "Phone calls filed"), or null: its origin (`CAPE_ORIGIN`,
 * or the apex) and the pair's secret. An apex alone reaches nothing.
 */
export function capePeer(e: Env = env()): { origin: string; secret: string } | null {
  return pairedPeer("cape", "LIBRARY_CAPE_SECRET", e as unknown as Record<string, string | undefined>);
}

/** Foxden Admin as Library's AI gateway and token minter, or null when it is not connected. */
export function adminPeer(e: Env = env()): { origin: string; secret: string } | null {
  return adminConnected(e) ? { origin: e.CODEFOX_AUTH_ORIGIN!.replace(/\/+$/, ""), secret: e.CODEFOX_AUTH_FEED_SECRET! } : null;
}

let cached: Env | undefined;
export function env(): Env {
  return (cached ??= parseEnv(process.env));
}

const origin = (e: Env) => e.BASE_URL.replace(/\/+$/, "");

/** The Google client, or null. The redirect URI comes from BASE_URL: it must match the registered one byte for byte. */
export function googleOidcConfig(e: Env = env()): GoogleOidcConfig | null {
  if (!e.GOOGLE_CLIENT_ID || !e.GOOGLE_CLIENT_SECRET) return null;
  return { clientId: e.GOOGLE_CLIENT_ID, clientSecret: e.GOOGLE_CLIENT_SECRET, redirectUri: `${origin(e)}/api/auth/google/callback` };
}

/** The Microsoft Entra registration, or null unless its client pair is set, as for Google (`entraCredentials`). */
export function entraConfig(e: Env = env()): EntraConfig | null {
  const credentials = entraCredentials(e);
  return credentials ? { ...credentials, redirectUri: `${origin(e)}/api/auth/microsoft/callback` } : null;
}

/**
 * Sign-in through Foxden Admin, or null. Pairing is `CODEFOX_AUTH_ISSUER` and nothing else (never an
 * apex); the client id is Library's app id, the audience Admin's assertion names. The derivation is
 * `codefoxConfigFromEnv` (`@codefox/shared/auth/codefox-client`), the suite's one copy.
 */
export function codefoxAuthConfig(e: Env = env()): { issuer: string; clientId: string; redirectUri: string } | null {
  return codefoxConfigFromEnv(LIBRARY_APP_ID, e);
}

/** Admin's People page while people sign in through Admin, else null: then they are added there, not here. */
export function centralDirectoryConfig(e: Env = env()): CentralDirectory | null {
  if (!codefoxAuthConfig(e)) return null;
  const { CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN } = e;
  return centralDirectory({ CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN });
}

/** Where bug reports go, or null: the rail draws no button and the relay answers 503 (the secret is unset). */
export function bugReportDestination(e: Env = env()): { origin: string; secret: string } | null {
  return bugIntakeDestination(e as unknown as Record<string, string | undefined>);
}

/** Normalised, lowercased domains whose people may sign in through Google or Microsoft. */
export function allowedEmailDomains(e: Env = env()): string[] {
  return sharedAllowedEmailDomains(e.ALLOWED_EMAIL_DOMAINS ?? "");
}

/** The rooms' own origin, or null: then `/r/**` is served on BASE_URL (lib/outside/host.ts). */
export function roomsOrigin(e: Env = env()): string | null {
  return e.LIBRARY_ROOMS_ORIGIN ? new URL(e.LIBRARY_ROOMS_ORIGIN).origin : null;
}

/** The renderer (§10), or null: nothing is exported to PDF. */
export function renderer(e: Env = env()): { url: string } | null {
  return e.LIBRARY_RENDERER_URL ? { url: e.LIBRARY_RENDERER_URL.replace(/\/+$/, "") } : null;
}

/** What one render may cost (§10), each an operator setting. */
export function renderSettings(e: Env = env()): { timeoutMs: number; maxPages: number; maxBytes: number } {
  return { timeoutMs: e.LIBRARY_RENDER_TIMEOUT_SECONDS * 1000, maxPages: e.LIBRARY_RENDER_MAX_PAGES, maxBytes: e.LIBRARY_RENDER_MAX_MB * 1024 * 1024 };
}

/** Mail through Resend, or null: nothing is sent, and nothing that needs a verified address is offered. */
export type EmailConfig =
  | { backend: "resend"; apiKey: string; from: string; webhookSecret: string | null }
  | { backend: "smtp"; smtpUrl: string; from: string; webhookSecret: null };

export function email(e: Env = env()): EmailConfig | null {
  if (!e.LIBRARY_EMAIL_FROM) return null;
  const backend = inferEmailBackend(e as unknown as Record<string, string | undefined>);
  if (backend === "resend" && e.RESEND_API_KEY) return { backend, apiKey: e.RESEND_API_KEY, from: e.LIBRARY_EMAIL_FROM, webhookSecret: e.RESEND_WEBHOOK_SECRET ?? null };
  if (backend === "smtp" && e.SMTP_URL) return { backend, smtpUrl: e.SMTP_URL, from: e.LIBRARY_EMAIL_FROM, webhookSecret: null };
  return null;
}

/** Fennec, paired (§14: client spaces, deal rooms), or null. Its origin may come from an apex; only the secret switches it on. */
export function fennecPeer(e: Env = env()): { origin: string; secret: string } | null {
  return pairedPeer("fennec", "LIBRARY_FENNEC_SECRET", e as unknown as Record<string, string | undefined>);
}

/** Corsac, reached with the organisation's service identity's key (§14), or null. Its origin may come from an apex; only the key switches it on. */
export function corsac(e: Env = env()): { origin: string; apiKey: string } | null {
  if (!e.CORSAC_ORIGIN || !e.CORSAC_API_KEY) return null;
  return { origin: e.CORSAC_ORIGIN.replace(/\/+$/, ""), apiKey: e.CORSAC_API_KEY };
}

/** Artifacts' limits and link lifetimes (§10), each an operator setting. */
export function artifactSettings(e: Env = env()): { inlineMaxBytes: number; maxFiles: number; maxBytes: number; frameTtlMs: number; mediaTtlMs: number } {
  return {
    inlineMaxBytes: e.LIBRARY_ARTIFACT_INLINE_KB * 1024,
    maxFiles: e.LIBRARY_ARTIFACT_MAX_FILES,
    maxBytes: e.LIBRARY_MAX_FILE_MB * 1024 * 1024,
    frameTtlMs: e.LIBRARY_FRAME_TOKEN_SECONDS * 1000,
    mediaTtlMs: e.LIBRARY_MEDIA_TOKEN_HOURS * 3600 * 1000,
  };
}

/**
 * Where an artifact's frame and media are served for each audience's page (§10): members' on BASE_URL
 * (`/_f/`, `/_m/`), outsiders' under `/r/` on the rooms origin, or BASE_URL when it has none.
 */
export function artifactOrigins(e: Env = env()): { app: string; rooms: string } {
  const app = new URL(e.BASE_URL).origin;
  return { app, rooms: roomsOrigin(e) ?? app };
}

/** Corsac's signed events (a document completed or voided), or null: then the gate reconciles by asking. */
export function corsacEvents(e: Env = env()): { origin: string; apiKey: string; webhookSecret: string } | null {
  const c = corsac(e);
  return c && e.CORSAC_WEBHOOK_SECRET ? { ...c, webhookSecret: e.CORSAC_WEBHOOK_SECRET } : null;
}

/** Shares' and outsiders' limits and lifetimes (§8.4), each an operator setting. */
export function shareSettings(e: Env = env()): {
  codeTtlMs: number;
  codeTries: number;
  codesPerAddressHourly: number;
  codesPerLinkHourly: number;
  /** A room's own link, for everyone inviting themselves through it: codes mailed an hour. Three times one link's codes, so it needs no setting of its own. (People let in by an open link an hour are the room's own number, 0099.) */
  joinCodesPerLinkHourly: number;
  passwordTriesHourly: number;
  visitTtlMs: number;
  defaultExpiryDays: number | null;
} {
  return {
    codeTtlMs: e.LIBRARY_VERIFY_CODE_MINUTES * 60_000,
    codeTries: e.LIBRARY_VERIFY_CODE_TRIES,
    codesPerAddressHourly: e.LIBRARY_VERIFY_CODES_PER_ADDRESS,
    codesPerLinkHourly: e.LIBRARY_VERIFY_CODES_PER_LINK,
    joinCodesPerLinkHourly: e.LIBRARY_VERIFY_CODES_PER_LINK * 3,
    passwordTriesHourly: e.LIBRARY_SHARE_PASSWORD_TRIES,
    visitTtlMs: e.LIBRARY_SHARE_VISIT_HOURS * 3_600_000,
    defaultExpiryDays: e.LIBRARY_SHARE_EXPIRY_DAYS > 0 ? e.LIBRARY_SHARE_EXPIRY_DAYS : null,
  };
}

/** Room visits' thresholds and limits, each an operator setting. */
export function visitSettings(e: Env = env()): {
  alertAfterSeconds: number;
  readingNowMs: number;
  progressMs: number;
  callsPerMinute: number;
  questionsPerHour: number;
  alertStaleMs: number;
  timeZone: string;
} {
  return {
    alertAfterSeconds: e.LIBRARY_ROOM_ALERT_AFTER_SECONDS,
    readingNowMs: e.LIBRARY_ROOM_READING_NOW_SECONDS * 1000,
    progressMs: e.LIBRARY_ROOM_PROGRESS_MINUTES * 60_000,
    callsPerMinute: e.LIBRARY_ROOM_CALLS_PER_MINUTE,
    questionsPerHour: e.LIBRARY_ROOM_QUESTIONS_PER_HOUR,
    alertStaleMs: e.LIBRARY_ROOM_ALERT_STALE_HOURS * 3_600_000,
    timeZone: e.LIBRARY_ROOM_TIME_ZONE,
  };
}

/** Slack for room alerts, or null: nothing is sent there, whatever a room names. */
export function slack(e: Env = env()): { token: string } | null {
  return e.SLACK_BOT_TOKEN ? { token: e.SLACK_BOT_TOKEN } : null;
}

/** Link cards in Slack, or null: off unless both the bot token and the signing secret are set. */
export function slackUnfurls(e: Env = env()): { token: string; signingSecret: string; baseUrl: string } | null {
  return e.SLACK_BOT_TOKEN && e.SLACK_SIGNING_SECRET ? { token: e.SLACK_BOT_TOKEN, signingSecret: e.SLACK_SIGNING_SECRET, baseUrl: origin(e) } : null;
}

/** The gate's reconciliation (§11.4): its schedule, which is also the longest a confirmation counts, and a source's budget. */
export function gateSettings(e: Env = env()): { reconcileEveryMs: number; budgetMs: number } {
  return { reconcileEveryMs: e.LIBRARY_GATE_RECONCILE_MINUTES * 60_000, budgetMs: e.LIBRARY_GATE_RECONCILE_BUDGET_MS };
}

/** Phase 3's limits and defaults, each an operator setting. */
export interface TogetherSettings {
  commentMaxChars: number;
  mentionsPerComment: number;
  threadsPerPage: number;
  openProposalsPerPage: number;
  /** Days after which a closed proposal's text is removed; null keeps it for good. */
  closedProposalDays: number | null;
  digestHour: number;
  defaultTimeZone: string;
  noticeStaleMs: number;
  inboxRetentionDays: number;
  aiSessionIdleMs: number;
  revertPagesPerCall: number;
  templateMaxPages: number;
}

export function togetherSettings(e: Env = env()): TogetherSettings {
  return {
    commentMaxChars: e.LIBRARY_COMMENT_MAX_CHARS,
    mentionsPerComment: e.LIBRARY_MENTIONS_PER_COMMENT,
    threadsPerPage: e.LIBRARY_THREADS_PER_PAGE,
    openProposalsPerPage: e.LIBRARY_OPEN_PROPOSALS_PER_PAGE,
    closedProposalDays: e.LIBRARY_CLOSED_PROPOSAL_DAYS > 0 ? e.LIBRARY_CLOSED_PROPOSAL_DAYS : null,
    digestHour: e.LIBRARY_DIGEST_HOUR,
    defaultTimeZone: e.LIBRARY_DEFAULT_TIME_ZONE,
    noticeStaleMs: e.LIBRARY_NOTICE_STALE_HOURS * 3_600_000,
    inboxRetentionDays: e.LIBRARY_INBOX_RETENTION_DAYS,
    aiSessionIdleMs: e.LIBRARY_AI_SESSION_IDLE_MINUTES * 60_000,
    revertPagesPerCall: e.LIBRARY_REVERT_PAGES_PER_CALL,
    templateMaxPages: e.LIBRARY_TEMPLATE_MAX_PAGES,
  };
}

/** Ask's limits (design §13.2), each an operator setting. */
export interface AskLimits {
  pages: number;
  passageChars: number;
  contextChars: number;
  answerTokens: number;
  /** A whole page written by AI (a first draft, a room's front page): longer than an answer. */
  pageTokens: number;
  perMinute: number;
  logDays: number;
}

export function askLimits(e: Env = env()): AskLimits {
  return {
    pages: e.LIBRARY_ASK_PAGES,
    passageChars: e.LIBRARY_ASK_PASSAGE_CHARS,
    contextChars: e.LIBRARY_ASK_CONTEXT_CHARS,
    answerTokens: e.LIBRARY_ASK_ANSWER_TOKENS,
    pageTokens: e.LIBRARY_ASK_PAGE_TOKENS,
    perMinute: e.LIBRARY_ASK_PER_MINUTE,
    logDays: e.LIBRARY_ASK_LOG_DAYS,
  };
}

/**
 * Each suite product's origin as this box knows it (its own `*_ORIGIN`, or the apex), or null. An origin only says
 * where a product is: whether its links are live is also Admin being connected and the product's own switch
 * (lib/suite/settings.ts), so an apex alone switches nothing on.
 */
export function suiteOrigins(e: Env = env()): { fennec: string | null; recall: string | null; corsac: string | null } {
  const o = (v: string | undefined) => (v ? v.replace(/\/+$/, "") : null);
  return { fennec: o(e.FENNEC_ORIGIN), recall: o(e.RECALL_ORIGIN), corsac: o(e.CORSAC_ORIGIN) };
}

/** The suite graph's per-call deadline and per-view cap (§7.6), each an operator setting. */
export function suiteLimits(e: Env = env()): { timeoutMs: number; refsPerView: number } {
  return { timeoutMs: e.LIBRARY_SUITE_TIMEOUT_MS, refsPerView: e.LIBRARY_SUITE_REFS_PER_VIEW };
}

/** The Corsac door's pair (rooms by reference), or null. Its origin may come from an apex; only the secret switches it on. */
export function corsacDoor(e: Env = env()): { origin: string; secret: string } | null {
  return pairedPeer("corsac", "LIBRARY_CORSAC_SECRET", e as unknown as Record<string, string | undefined>);
}

/**
 * The pair a product files its documents through (`/api/suite/documents`):
 * the same pair, secret and origin it already has with Library, so filing adds no key. Null while it is unpaired.
 */
export function filingPeer(source: FilingSource, e: Env = env()): { origin: string; secret: string } | null {
  switch (source) {
    case "corsac":
      return corsacDoor(e);
    case "fennec":
      return fennecPeer(e);
  }
}

/**
 * The secret a product signs its file requests with (`/api/suite/objects`),
 * or null while that product is not linked: its `files:<app>` link, derived from the box key for a product on
 * `CODEFOX_SUITE` or wired by hand as `FILES_SECRET_<APP>`. Read from the raw environment, as `suiteLink` is
 * everywhere, so a product added to the box later needs no change here.
 */
export function filesSecret(app: LibraryObjectApp, raw: Record<string, string | undefined> = process.env): string | null {
  return suiteLink(filesLinkPurpose(app), LIBRARY_APP_ID, raw, app)?.secret ?? null;
}
