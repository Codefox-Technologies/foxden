import { pgEnum } from "drizzle-orm/pg-core";
// A VALUE import from the shared package, not a type import — these two arrays
// ARE the database enums below, so the contract the products already speak and
// the columns this service writes cannot drift apart.
//
// The `.ts` extension is required: the package is buildless and ships source,
// so a bare specifier resolves under `tsc` but under no bundler. The leaf
// module is imported rather than the `contracts` barrel to avoid pulling
// `deliver.ts`/`hmac.ts` into this app's graph for the sake of two arrays.
import { APP_IDS, REVOCATION_REASONS } from "@codefox/shared/contracts/events.ts";

/**
 * Which product. `'pulse'` exists from day one so adding the product later is
 * a row, not a migration on a live multi-client table — and `'management'` is
 * the console itself, which is an app you can be granted like any other.
 *
 * Never `'crm'`: the app id is `'fennec'` everywhere in the suite, matching the
 * contracts `source` enum.
 */
export const appId = pgEnum("app_id", APP_IDS);

/**
 * Why access ended. Closed, and taken verbatim from the shared contract so the
 * feed cannot emit a reason a consumer's schema rejects. `schema.test.ts`
 * asserts the two lists are identical, and `tests/integration/schema.test.ts`
 * asserts the *database* type matches too.
 */
export const revocationReason = pgEnum("revocation_reason", REVOCATION_REASONS);

/**
 * Home vs client. The distinction is a safety boundary, not a label: Fennec has
 * no tenancy columns at all, so a `fennec` grant is total access to Codefox's
 * own CRM data. Only the single home org may hold the home-org-only apps, and
 * `orgs_single_home` makes "single" a database fact.
 */
export const orgKind = pgEnum("org_kind", ["home", "client"]);

/** Org lifecycle. `offboarded` is terminal; `suspended` is reversible. */
export const orgStatus = pgEnum("org_status", ["active", "suspended", "offboarded"]);

export const identityStatus = pgEnum("identity_status", ["active", "suspended"]);

/**
 * What an identity is. `person` is everyone who signs in; `agent` is a
 * non-human principal the console creates and credentials, which never signs
 * in and holds no `sso_links` row (migration 0025).
 */
export const identityKind = pgEnum("identity_kind", ["person", "agent"]);

/**
 * A signing key's place in the rotation. Two keys are live at once (`active`
 * signs, `next` is already published in JWKS so consumers have cached it before
 * it ever signs); `retired` stays in the table because assertions it signed may
 * still be in flight, and because deleting it would lose the audit trail.
 */
export const signingKeyStatus = pgEnum("signing_key_status", ["active", "next", "retired"]);

/**
 * An entry in the access-change feed. See `access.ts` for why grants and
 * revocations share one table and one cursor.
 */
export const accessEventKind = pgEnum("access_event_kind", ["granted", "revoked"]);

/**
 * Model-capability hint for the LLM gateway (see `llm.ts`) — deliberately the
 * same values as `@codefox/shared/ai/core.ts`'s `ModelTier` type. That
 * module is dependency-free by test and exports no runtime array to import
 * (only the type), so this list is hand-kept in sync rather than generated —
 * unlike `appId`/`revocationReason` above. If a new tier is ever added there,
 * add it here AND as an `ALTER TYPE llm_tier ADD VALUE` migration in the same
 * change (0008 is the precedent) — this array only types the columns; the
 * label Postgres accepts comes from the migration.
 */
//
// `decide` is the classifier tier (`ClassifyTier`, TypeSafe's Jev behind
// `/api/llm/classify`) — deliberately not a `ModelTier`, but it shares these
// two columns so a classify call meters and routes exactly like a completion
// (migration 0023).
//
// `transcribe` is speech-to-text (`TranscribeTier`, Whisper on Groq behind
// `/api/llm/transcribe`) — metered here like the others (migration 0029), and
// routed per app like them (`audio-routing.ts`, seeded by
// 0032), only ever to a model in pricing.ts's TRANSCRIPTION_MODELS.
//
// `speak` is text-to-speech (`SpeakTier`, Orpheus on Groq behind
// `/api/llm/speak`) — metered by characters (migration 0030), routed the same
// way, only ever to a model in SPEECH_MODELS.
export const llmTier = pgEnum("llm_tier", ["fast", "best", "realtime", "decide", "transcribe", "speak", "embed"]);

/**
 * `llm_usage` row lifecycle. `started` is written before the provider call so
 * a crash mid-flight still leaves evidence a call was attempted; `succeeded`/
 * `failed` is the best-effort finish. There is no `cancelled` — a client
 * abort still resolves to one of these two once the provider call returns or
 * times out.
 */
export const llmUsageStatus = pgEnum("llm_usage_status", ["started", "succeeded", "failed"]);

/**
 * Whether `llm_usage.org_id` was resolved from `app_identities`. `unresolved`
 * is a first-class, expected value — not an error — so a caller with no
 * mapped identity still gets billed usage instead of a dropped or failing
 * request. See `usage.ts`.
 */
export const llmAttribution = pgEnum("llm_attribution", ["resolved", "unresolved"]);
