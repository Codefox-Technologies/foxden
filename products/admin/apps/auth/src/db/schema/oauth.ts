import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { identities } from "./identity";
import { appId } from "./enums";

/**
 * Neither table stores anything a leak could replay: a client's link secret is AES-256-GCM at rest, and only
 * the *keyed hash* of a code is kept.
 */

/**
 * `redirect_uris` is compared by **exact string equality in the application**, never a `LIKE`, a prefix or a
 * glob: that is the whole defence against `https://app.example.com.evil.test`.
 */
export const oauthClients = pgTable(
  "oauth_clients",
  {
    /** The `client_id` itself, written by hand into a product's environment. */
    id: text("id").primaryKey(),
    /** The `aud` of every assertion this client can obtain. One client, one app. */
    app: appId("app").notNull(),
    name: text("name").notNull(),
    redirectUris: text("redirect_uris").array().notNull(),
    /**
     * AES-256-GCM under `purposeKey('link', link_key_version)`. Reversible, because verifying an HMAC needs the
     * key itself.
     */
    linkSecretEncrypted: text("link_secret_encrypted").notNull(),
    /** Which `APP_SECRET`-derived key wrapped {@link linkSecretEncrypted}. Not a signing `kid`. */
    linkKeyVersion: integer("link_key_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * Never DELETE, timestamp instead. A disabled client is refused as `unknown_client`, so nobody learns whether
     * the id exists.
     */
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (t) => [
    index("oauth_clients_app_idx").on(t.app),
    /**
     * Code-shaped, so the id can be an audit `entity_id` and a rate-limit key without ever carrying an email or a
     * URL.
     */
    check("oauth_clients_id_ck", sql`${t.id} ~ '^[a-z][a-z0-9_-]{1,63}$'`),
    /**
     * An empty allowlist would refuse every redirect. Refused at registration instead, where the operator can fix
     * it.
     */
    check("oauth_clients_redirect_uris_ck", sql`array_length(${t.redirectUris}, 1) >= 1`),
  ],
);

/**
 * 256-bit, 60 seconds, single-use. Only `hashToken(code, 'code')` is stored: the raw code travels in a
 * redirect URL (history, `Referer`, proxy logs), and a *keyed* hash means a database read cannot mint one
 * either.
 * One code yields one assertion. `assertion_jti` is `UNIQUE`, so the issuer can never emit a `jti` twice. A
 * **code replay** means the code leaked: it sets `assertion_revoked_at` in the same transaction that refuses
 * the replay.
 */
export const authCodes = pgTable(
  "auth_codes",
  {
    id: text("id").primaryKey(),
    /** `hashToken(code, 'code')`. The code itself is never stored. */
    codeHash: text("code_hash").notNull().unique(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClients.id),
    /** The `aud` this code can become, copied from the client at issue time. */
    app: appId("app").notNull(),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    redirectUri: text("redirect_uri").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    /**
     * `S256` and nothing else, by a CHECK: `plain` is a PKCE downgrade, and a later code path cannot forget a
     * constraint.
     */
    codeChallengeMethod: text("code_challenge_method").notNull().default("S256"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Burn marker. Set by an atomic conditional UPDATE, never by read-then-write. */
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    assertionJti: text("assertion_jti"),
    assertionExpiresAt: timestamp("assertion_expires_at", { withTimezone: true }),
    assertionRevokedAt: timestamp("assertion_revoked_at", { withTimezone: true }),
    /**
     * The browser that asked, so a sign-out there can tell every product it signed into
     * (`modules/oidc/logout.ts`). Null on old codes.
     */
    sid: text("sid"),
    /** When the person last actually signed in to Admin: the assertion's `auth_time`. Null on old codes. */
    authTime: timestamp("auth_time", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("auth_codes_assertion_jti_uq").on(t.assertionJti),
    index("auth_codes_identity_idx").on(t.identityId),
    index("auth_codes_expires_idx").on(t.expiresAt),
    index("auth_codes_sid_idx").on(t.sid),
    check("auth_codes_method_ck", sql`${t.codeChallengeMethod} = 'S256'`),
    check(
      "auth_codes_assertion_ck",
      sql`(${t.assertionJti} IS NULL) = (${t.assertionExpiresAt} IS NULL)`,
    ),
    check(
      "auth_codes_revoked_ck",
      sql`${t.assertionRevokedAt} IS NULL OR ${t.assertionJti} IS NOT NULL`,
    ),
  ],
);
