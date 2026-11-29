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
 * Who exists, and how they are known.
 *
 * One rule governs this whole file: **an identity belongs to exactly one org**.
 * `identities.org_id` is `NOT NULL` and there is no join table, because a
 * person who is a member of two orgs is two identities — which is what makes
 * "suspend this client" a bounded operation instead of a graph traversal.
 */

export const orgs = pgTable(
  "orgs",
  {
    /** `org_<slug>` — the one id shape a human writes (env, runbooks, URLs). */
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /**
     * NULLABLE on purpose: a client org may have no domain of its own (an
     * agency's contractors on assorted mailboxes), and a domain is not a
     * membership list — see `auto_provision`.
     */
    domain: text("domain").unique(),
    kind: orgKind("kind").notNull().default("client"),
    status: orgStatus("status").notNull().default("active"),
    /**
     * Whether a *new* address on this org's domain may sign in without an
     * invitation. FALSE by default, which is the whole point: mapping a domain
     * to an org must not silently admit every Google account on that domain.
     * Codefox's home org sets it true (today's Arctic behaviour); client orgs
     * stay false and admit only invited addresses.
     */
    autoProvision: boolean("auto_provision").notNull().default(false),
    /** `{ recall: true, fennec: false, ... }` — org-level app availability. */
    appEnabled: jsonb("app_enabled").$type<Record<string, boolean>>().notNull().default({}),
    /**
     * Per-org configuration with no schema yet. Present from day one so the
     * first per-org setting is a code change rather than a migration on a live
     * multi-client table.
     */
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  },
  (t) => [
    /**
     * Exactly one home org, enforced by the database.
     *
     * A `fennec` or `management` grant is total access — Fennec has no tenancy
     * columns, so there is nothing to scope it by. The code that refuses those
     * grants to client orgs asks "is this the home org?", and that question has
     * a safe answer only while "the home org" is singular. A partial unique
     * index makes a second one an error at INSERT, not a bug found later.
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
    /** True once the name was set on purpose (the person, or an owner); a provider sign-in then leaves it (0048). */
    nameChosen: boolean("name_chosen").notNull().default(false),
    /** How the photo came to be: NULL never chosen (a Google sign-in may bring one in), 'none' removed (0048). */
    photoSource: text("photo_source").$type<"upload" | "google" | "microsoft" | "none">(),
    status: identityStatus("status").notNull().default("active"),
    /**
     * True only while the current suspension is a directory sync's. A sync
     * reactivates exactly these; a person suspended by hand stays suspended.
     */
    suspendedByDirectory: boolean("suspended_by_directory").notNull().default(false),
    /**
     * `agent` never signs in, is never claimed by a first sign-in and never
     * holds an `sso_links` row; it reaches the products only through a `cfs_`
     * key an owner minted for it.
     */
    kind: identityKind("kind").notNull().default("person"),
    /**
     * The person answerable for an agent. NULL for every person
     * (`identities_owner_agent_only_ck`).
     */
    ownerIdentityId: text("owner_identity_id").references((): AnyPgColumn => identities.id, {
      onDelete: "set null",
    }),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    /**
     * How the last completed sign-in got in: `email` (a mailed link), `google`,
     * `entra` or `setup_link` (0051). NULL until the first one after that
     * migration. Read by the setup link's window and by nothing else: see
     * `modules/signin/sign-in-record.ts`.
     */
    lastLoginMethod: text("last_login_method"),
  },
  (t) => [index("identities_org_idx").on(t.orgId)],
);

/**
 * The provider subject is the identity. Email is a display attribute that can
 * be changed at the IdP, reassigned to a new employee, or spoofed by a provider
 * that does not verify it — so a link is keyed on `(provider, subject)` and
 * never on the address.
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
 * Opaque server-side sessions for the console's own admins.
 *
 * Deliberately Fennec's pattern rather than this service's own assertions: the
 * console must not depend on the issuer it administers. If assertion issuance
 * breaks, an admin still has to be able to log in and fix it.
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
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("auth_sessions_identity_idx").on(t.identityId)],
);

/**
 * Invitations — the membership list a domain mapping is not.
 *
 * Modelled column-for-column on Fennec's `user_invitations`, plus the two
 * columns multi-org needs: the org the invitee joins, and the apps they get on
 * accept. Delivery is **out-of-band**: creating an invitation returns a URL for
 * the admin to send however they already talk to that person. This service has
 * no mail infrastructure and needs none.
 */
export const invitations = pgTable(
  "invitations",
  {
    id: text("id").primaryKey(),
    /** Normalized lowercase, matching `identities.email`. */
    email: text("email").notNull(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    name: text("name"),
    /**
     * `hashToken(token, 'invite')` under *this service's* `codefox-auth:`
     * purpose prefix. Never Fennec's `codefox-crm:` — the raw token is what the
     * invitee holds, and two services deriving from a shared secret value must
     * not accept each other's tokens.
     */
    tokenHash: text("token_hash").notNull().unique(),
    invitedBy: text("invited_by").references(() => identities.id, { onDelete: "set null" }),
    /**
     * `[{ app, role }]` — applied on accept. Roles are the target app's own
     * vocabulary, stored verbatim; see `app_grants`.
     */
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
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("invitations_email_idx").on(t.email),
    index("invitations_org_idx").on(t.orgId),
  ],
);

/**
 * The identity ⇄ product-account mapping, and the reason no foreign key in
 * Arctic or Fennec is ever rewritten.
 *
 * Each product keeps its own user ids and its own rows. This table records
 * "identity X is user Y in app Z", so a revocation can name the row a product
 * must act on (`external_user_id`) without that product having heard of
 * `idn_*` ids.
 *
 * Two uniques, both load-bearing: `(app, external_user_id)` stops two
 * identities claiming the same product account, and `(identity_id, app)` stops
 * one identity holding two accounts in the same product.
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
