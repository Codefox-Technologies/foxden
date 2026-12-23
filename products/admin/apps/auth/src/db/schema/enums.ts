import { pgEnum } from "drizzle-orm/pg-core";
// A VALUE import: these two arrays ARE the database enums below, so the contract and the columns cannot drift.
// The `.ts` extension is required, because the package ships source. The leaf module, not the `contracts`
// barrel, to keep `deliver.ts` and `hmac.ts` out.
import { APP_IDS, REVOCATION_REASONS } from "@codefox/shared/contracts/events.ts";

/**
 * `'management'` is the console itself, an app you can be granted like any other. Never `'crm'`: the id is
 * `'fennec'` everywhere.
 */
export const appId = pgEnum("app_id", APP_IDS);

/** Taken from the shared contract, so the feed cannot emit a reason a consumer's schema rejects. */
export const revocationReason = pgEnum("revocation_reason", REVOCATION_REASONS);

/**
 * A safety boundary, not a label: a `fennec` grant is total access, because Fennec has no tenancy columns.
 * Only the single home org (`orgs_single_home`) may hold the home-org-only apps.
 */
export const orgKind = pgEnum("org_kind", ["home", "client"]);

/** `offboarded` is terminal; `suspended` is reversible. */
export const orgStatus = pgEnum("org_status", ["active", "suspended", "offboarded"]);

export const identityStatus = pgEnum("identity_status", ["active", "suspended"]);

/** An `agent` never signs in and holds no `sso_links` row. */
export const identityKind = pgEnum("identity_kind", ["person", "agent"]);

/**
 * `active` signs; `next` is already in the JWKS so consumers have cached it before it signs; `retired` stays
 * because assertions it signed may still be in flight.
 */
export const signingKeyStatus = pgEnum("signing_key_status", ["active", "next", "retired"]);

export const accessEventKind = pgEnum("access_event_kind", ["granted", "revoked"]);

/**
 * The same values as `ModelTier` in `@codefox/shared/ai/core.ts`, kept in step by hand because it exports only
 * a type. A new tier is added there, here AND as an `ALTER TYPE llm_tier ADD VALUE` migration: this array only
 * types the columns.
 */
// No product calls `decide`; the label stays because Postgres cannot drop one and old rows may hold it.
// `transcribe`, `speak`, `embed` and `image` route only to a model in pricing.ts's own list for that tier.
export const llmTier = pgEnum("llm_tier", ["fast", "best", "realtime", "decide", "transcribe", "speak", "embed", "image"]);

/**
 * `started` is written before the provider call, so a crash mid-flight still leaves evidence. A client abort
 * resolves to one of the other two.
 */
export const llmUsageStatus = pgEnum("llm_usage_status", ["started", "succeeded", "failed"]);

/**
 * `unresolved` is expected, not an error: a caller with no mapped identity still gets its usage recorded. See
 * `usage.ts`.
 */
export const llmAttribution = pgEnum("llm_attribution", ["resolved", "unresolved"]);
