import { check, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { signingKeyStatus } from "./enums";

/**
 * The assertion signing keyring.
 *
 * Two identifiers, two axes, never conflated:
 *
 *   - `kid` — the RFC 7638 JWK thumbprint of the public key. Public, published
 *     in JWKS, put in the JWS header, and what a verifier looks up. Changes
 *     when the keypair rotates.
 *   - `key_version` — which `APP_SECRET`-derived AES key wrapped the private
 *     half at rest. Never leaves the box; changes only when the wrapping scheme
 *     or the secret does. See `CURRENT_KEY_VERSION` in `common/crypto.ts`.
 *
 * Rotating one does not require rotating the other. Storing both is what keeps
 * that true.
 */
export const signingKeys = pgTable(
  "signing_keys",
  {
    id: text("id").primaryKey(),
    /** RFC 7638 JWK thumbprint. Unique — a duplicate would make lookup ambiguous. */
    kid: text("kid").notNull().unique(),
    keyVersion: integer("key_version").notNull(),
    /**
     * Ed25519 only. Pinned in the column so a key with any other algorithm
     * cannot be stored, let alone served: a second algorithm is what
     * algorithm-confusion attacks confuse a verifier with, and the fix starts
     * with never having one.
     */
    alg: text("alg").notNull().default("EdDSA"),
    publicJwk: jsonb("public_jwk").$type<Record<string, unknown>>().notNull(),
    /** AES-256-GCM under `purposeKey('signing', key_version)`. Never logged. */
    privateKeyEncrypted: text("private_key_encrypted").notNull(),
    status: signingKeyStatus("status").notNull().default("next"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
  },
  (t) => [
    index("signing_keys_status_idx").on(t.status),
    check("signing_keys_alg_ck", sql`${t.alg} = 'EdDSA'`),
  ],
);
