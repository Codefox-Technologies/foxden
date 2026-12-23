import {
  type AnyPgColumn,
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { appId, identityKind, identityStatus, orgKind, orgStatus } from "./enums";

/**
 * **An identity belongs to exactly one org**: a person in two orgs is two identities, which keeps "suspend
 * this org" a bounded operation.
 */

export const orgs = pgTable(
  "orgs",
  {
    /** `org_<slug>`, the one id shape a human writes. */
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /**
     * NULLABLE on purpose: an org may have no domain, and a domain is not a membership list (see
     * `auto_provision`).
     */
    domain: text("domain").unique(),
    kind: orgKind("kind").notNull().default("client"),
    status: orgStatus("status").notNull().default("active"),
    /**
     * Whether a *new* address on this org's domain may sign in without an invitation. FALSE by default: mapping a
     * domain must not silently admit every account on it.
     */
    autoProvision: boolean("auto_provision").notNull().default(false),
    appEnabled: jsonb("app_enabled").$type<Record<string, boolean>>().notNull().default({}),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  },
  (t) => [
    /**
     * Exactly one home org. The code that refuses `fennec` and `management` grants to other orgs asks "is this the
     * home org?", which is safe only while there is one.
     */
    uniqueIndex("orgs_single_home").on(t.kind).where(sql`${t.kind} = 'home'`),
  ],
);

export const identities = pgTable(
  "identities",
  {
    id: text("id").primaryKey(),
    /** Normalized lowercase. A display attribute, never the join key. */
    email: text("email").notNull().unique(),
    name: text("name"),
    image: text("image"),
    /** True once the name was set on purpose; a provider sign-in then leaves it. */
    nameChosen: boolean("name_chosen").notNull().default(false),
    /** NULL: never chosen, so a Google sign-in may bring one in. 'none': removed. */
    photoSource: text("photo_source").$type<"upload" | "google" | "microsoft" | "none">(),
    status: identityStatus("status").notNull().default("active"),
    /** A sync reactivates exactly these; a person suspended by hand stays suspended. */
    suspendedByDirectory: boolean("suspended_by_directory").notNull().default(false),
    /**
     * An `agent` never signs in, is never claimed by a first sign-in and never holds an `sso_links` row; it
     * reaches the products only through a `cfs_` key an owner minted.
     */
    kind: identityKind("kind").notNull().default("person"),
    /** The person answerable for an agent. NULL for every person (`identities_owner_agent_only_ck`). */
    ownerIdentityId: text("owner_identity_id").references((): AnyPgColumn => identities.id, {
      onDelete: "set null",
    }),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    /**
     * `email`, `google`, `entra` or `setup_link`. Read by the setup link's window and nothing else
     * (`modules/signin/sign-in-record.ts`).
     */
    lastLoginMethod: text("last_login_method"),
  },
  (t) => [index("identities_org_idx").on(t.orgId)],
);

/**
 * A link is keyed on `(provider, subject)`, never on the address: an email can be changed, reassigned to
 * somebody else, or sent unverified by a provider.
 */
export const ssoLinks = pgTable(
  "sso_links",
  {
    id: text("id").primaryKey(),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    subject: text("subject").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("sso_links_provider_subject_uq").on(t.provider, t.subject),
    index("sso_links_identity_idx").on(t.identityId),
  ],
);

/**
 * Opaque sessions, not this service's own assertions: if issuance breaks, an admin must still be able to sign
 * in and fix it.
 */
export const authSessions = pgTable(
  "auth_sessions",
  {
    id: text("id").primaryKey(),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    ip: text("ip"),
    userAgent: text("user_agent"),
    /**
     * False for the Foxden portal, which vouches from its own session: such a session never proves a fresh
     * sign-in.
     */
    freshCredential: boolean("fresh_credential").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("auth_sessions_identity_idx").on(t.identityId)],
);

export const invitations = pgTable(
  "invitations",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    name: text("name"),
    /**
     * `hashToken(token, 'invite')` under this service's `codefox-auth:` prefix, never Fennec's: two services
     * sharing a secret value must not accept each other's tokens.
     */
    tokenHash: text("token_hash").notNull().unique(),
    invitedBy: text("invited_by").references(() => identities.id, { onDelete: "set null" }),
    /** Applied on accept. Roles are the target app's own words, stored verbatim; see `app_grants`. */
    apps: jsonb("apps")
      .$type<{ app: string; role: string }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedIdentityId: text("accepted_identity_id").references(() => identities.id, {
      onDelete: "set null",
    }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** Null: nothing was emailed, the Owner took the link. */
    mailedAt: timestamp("mailed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("invitations_email_idx").on(t.email),
    index("invitations_org_idx").on(t.orgId),
  ],
);

/**
 * "Identity X is user Y in app Z", so a revocation names the row a product must act on. Both uniques matter:
 * `(app, external_user_id)` stops two identities claiming one product account, `(identity_id, app)` stops one
 * identity holding two in a product.
 */
export const appIdentities = pgTable(
  "app_identities",
  {
    id: text("id").primaryKey(),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    app: appId("app").notNull(),
    /** The product's OWN user id, verbatim. Never normalized, never re-issued. */
    externalUserId: text("external_user_id").notNull(),
    linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("app_identities_app_external_uq").on(t.app, t.externalUserId),
    uniqueIndex("app_identities_identity_app_uq").on(t.identityId, t.app),
  ],
);
