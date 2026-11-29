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
 * The PKCE authorization-code flow's two tables. The assertion contract is
 * frozen and governs every rule encoded here.
 *
 * Neither table stores anything a leak could replay: a client's link secret is
 * AES-256-GCM at rest, and only the *keyed hash* of an authorization code is
 * kept, never the code.
 */

/**
 * A registered consuming app: which product it mints assertions for, and the
 * exact redirect URIs it may be sent back to.
 *
 * `redirect_uris` is an array compared by **exact string equality in the
 * application**, never a SQL `LIKE`, never a prefix, never a glob. That is the
 * whole defence against `https://app.example.com.evil.test` — an allowlisted
 * prefix is not an allowlisted origin, and every "starts with" check in an
 * OAuth server has eventually been someone's open redirect.
 */
export const oauthClients = pgTable(
  "oauth_clients",
  {
    /**
     * The `client_id` itself, not a surrogate: this value is written by hand
     * into a consuming app's environment (`CODEFOX_AUTH_CLIENT_ID=recall`), so
     * a generated id would only add a lookup nobody wants. The CHECK below
     * keeps it code-shaped, which is what lets it be logged and audited.
     */
    id: text("id").primaryKey(),
    /** The `aud` of every assertion this client can obtain. One client, one app. */
    app: appId("app").notNull(),
    name: text("name").notNull(),
    /** Exact-match allowlist. Order is irrelevant; membership is everything. */
    redirectUris: text("redirect_uris").array().notNull(),
    /**
     * The shared secret `POST /api/link` is signed with, AES-256-GCM at rest
     * under `purposeKey('link', link_key_version)`. Stored reversibly because
     * HMAC verification needs the key itself — a one-way hash cannot verify a
     * signature — and encrypted because a plaintext column would make a
     * database read into the ability to forge link calls.
     */
    linkSecretEncrypted: text("link_secret_encrypted").notNull(),
    /**
     * Which `APP_SECRET`-derived AES key wrapped {@link linkSecretEncrypted}.
     * The same axis as `signing_keys.key_version`, and just as separate from a
     * signing `kid`: re-wrapping secrets at rest changes nothing a consumer
     * can see.
     */
    linkKeyVersion: integer("link_key_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * Kill switch for a compromised client, following the house "never DELETE,
     * timestamp instead" pattern (`revoked_at`, `retired_at`, `suspended_at`).
     * A disabled client is refused as `unknown_client`: an attacker holding
     * stolen credentials learns whether the id exists from neither answer, and
     * the audit trail and its codes survive.
     */
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (t) => [
    index("oauth_clients_app_idx").on(t.app),
    /**
     * Code-shaped, so the id can be an audit `entity_id` and a rate-limit key
     * without ever carrying prose, an email or a URL.
     */
    check("oauth_clients_id_ck", sql`${t.id} ~ '^[a-z][a-z0-9_-]{1,63}$'`),
    /**
     * A client with an empty allowlist is a client whose every redirect is a
     * mismatch — refused correctly but confusingly. Refuse it at registration
     * instead, where the operator can still fix it.
     */
    check("oauth_clients_redirect_uris_ck", sql`array_length(${t.redirectUris}, 1) >= 1`),
  ],
);

/**
 * One issued authorization code, and the one assertion it may become.
 *
 * The code is 256-bit CSPRNG, lives 60 seconds, and is single-use. Only
 * `hashToken(code, 'code')` is stored: the raw code travels in a redirect URL,
 * which means browser history, `Referer` headers and any proxy log on the path
 * — so the database must not hold anything that a leaked log could be replayed
 * against, and a *keyed* hash means a database read alone cannot mint one
 * either.
 *
 * The assertion columns live here rather than in a table of their own because
 * a code yields exactly one assertion. `assertion_jti` being `UNIQUE` is the
 * issuer's half of the replay defence: the issuer can never emit the same
 * `jti` twice, so the verifier's dedup has something stable to dedup on.
 * `assertion_revoked_at` is what a **code replay** sets — an observed replay
 * means the code leaked, so the assertion it already produced is withdrawn in
 * the same transaction that refuses the replay.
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
    /** Copied from the client at issue time — the `aud` this code can become. */
    app: appId("app").notNull(),
    identityId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    /** The exact URI this code was issued for; re-checked at redemption. */
    redirectUri: text("redirect_uri").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    /**
     * `S256` and nothing else, enforced by a CHECK rather than by the route
     * that writes it. `plain` is not a weaker option to be discouraged, it is
     * a PKCE downgrade, and a constraint cannot be forgotten by a later code
     * path the way a validator can.
     */
    codeChallengeMethod: text("code_challenge_method").notNull().default("S256"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** Burn marker. Set by an atomic conditional UPDATE, never by read-then-write. */
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    assertionJti: text("assertion_jti"),
    assertionExpiresAt: timestamp("assertion_expires_at", { withTimezone: true }),
    assertionRevokedAt: timestamp("assertion_revoked_at", { withTimezone: true }),
    /**
     * The browser that asked (its suite id, the assertion's `sid`), so a sign-out in that browser can
     * tell every product it signed into (`modules/oidc/logout.ts`). Null on codes from before 0046.
     */
    sid: text("sid"),
    /**
     * When the person last actually signed in to Admin (the session's `created_at`), read back into the
     * assertion's `auth_time` for a product's step-up (amendment S4). Null on codes from before 0050.
     */
    authTime: timestamp("auth_time", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("auth_codes_assertion_jti_uq").on(t.assertionJti),
    index("auth_codes_identity_idx").on(t.identityId),
    index("auth_codes_expires_idx").on(t.expiresAt),
    index("auth_codes_sid_idx").on(t.sid),
    check("auth_codes_method_ck", sql`${t.codeChallengeMethod} = 'S256'`),
    /** An assertion has both a jti and an expiry, or neither: no half-record. */
    check(
      "auth_codes_assertion_ck",
      sql`(${t.assertionJti} IS NULL) = (${t.assertionExpiresAt} IS NULL)`,
    ),
    /** Nothing can be revoked that was never issued. */
    check(
      "auth_codes_revoked_ck",
      sql`${t.assertionRevokedAt} IS NULL OR ${t.assertionJti} IS NOT NULL`,
    ),
  ],
);
