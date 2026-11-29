import { boolean, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./identity";

// Migration 0007 is normative; these mirror its columns (§12, the AI connection).

/** A person's own `lbk_` key, or the one an OAuth connection ends in. Only its sha256 is stored. */
export const mcpKeys = pgTable("mcp_keys", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  userId: text("user_id").notNull(),
  label: text("label").notNull(),
  digestSha256: text("digest_sha256").notNull(),
  /** The key's first twelve characters, for telling keys apart. Not a credential. */
  prefix: text("prefix").notNull(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  /** Set, the key stops working on its next call. A row is never deleted. */
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** A key that only reads (0072): its tools/list holds the reads alone, and every other tool refuses it. */
  readOnly: boolean("read_only").notNull().default(false),
});

/** A client of the OAuth grant: claude.ai's published identity (a CIMD URL) or one that registered (`mcpc_`). */
export const oauthClients = pgTable("oauth_clients", {
  clientId: text("client_id").primaryKey(),
  clientName: text("client_name").notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  /** sha256 of a confidential client's secret (0047); null is a public client, which every Library client is. */
  clientSecretHash: text("client_secret_hash"),
  /** A client created by hand (0047). Nothing sets it yet. */
  manual: boolean("manual").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A single-use authorization code, stored as its hash. */
export const oauthAuthCodes = pgTable("oauth_auth_codes", {
  id: text("id").primaryKey(),
  codeHash: text("code_hash").notNull().unique(),
  clientId: text("client_id")
    .notNull()
    .references(() => oauthClients.clientId, { onDelete: "cascade" }),
  // 0007's foreign key has no ON DELETE, unlike every other product's: a Library user row is never deleted.
  userId: text("user_id")
    .notNull()
    .references(() => users.id),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  scope: text("scope"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One `create_space` per (organisation, actor, idempotency key): a retry answers with the space the first call made. */
export const spaceReceipts = pgTable(
  "space_receipts",
  {
    organisationId: text("organisation_id").notNull(),
    actorId: text("actor_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    spaceId: text("space_id").notNull(),
    /** sha256 hex of the request it answered: the same key on another request is refused. */
    requestHash: text("request_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.actorId, t.idempotencyKey] })],
);
