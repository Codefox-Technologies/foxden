import { check, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { signingKeyStatus } from "./enums";

/**
 * `kid` is the RFC 7638 thumbprint of the public key, published in the JWKS. `key_version` says which
 * `APP_SECRET`-derived key wrapped the private half (`CURRENT_KEY_VERSION` in `common/crypto.ts`). They rotate
 * independently, so both are stored.
 */
export const signingKeys = pgTable(
  "signing_keys",
  {
    id: text("id").primaryKey(),
    kid: text("kid").notNull().unique(),
    keyVersion: integer("key_version").notNull(),
    /** Ed25519 only, pinned in the column: a second algorithm is what algorithm-confusion attacks need. */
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
