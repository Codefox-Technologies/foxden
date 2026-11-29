import { createPrivateKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { calculateJwkThumbprint } from "jose";
import { and, eq, gt, isNotNull, or, sql as dsql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { signingKeys } from "@/db/schema";
import { CURRENT_KEY_VERSION, decryptSecret, encryptSecret } from "@/common/crypto";
import { newId } from "@/common/ids";
import { RETIRED_KEY_GRACE_SECONDS } from "@/modules/oidc/validation";

/**
 * The assertion signing keyring: generation, publication and rotation.
 *
 * **Two identifiers, two axes, never conflated** (see `db/schema/keys.ts`):
 *
 *  - `kid` — the RFC 7638 thumbprint of the public JWK. Public, published in
 *    JWKS, in the JWS header, and what a verifier looks up.
 *  - `key_version` — which `APP_SECRET`-derived AES key wrapped the private
 *    half *at rest*. Never leaves the box.
 *
 * Rotating the keypair is a status flip and needs **no consumer redeploy**, and
 * that guarantee rests entirely on `next` being published *before* it ever
 * signs: consumers have already cached it when it starts signing, so no
 * consumer ever meets an unknown `kid` at the flip. Publishing only the active
 * key would turn every rotation into a coordinated deploy.
 */

/** Ed25519 and nothing else. A second algorithm is what confusion attacks confuse. */
const ALG = "EdDSA" as const;

/** A JWKS entry as served. `alg`/`use` are advisory; `kid` is what a verifier matches. */
export interface PublicJwk {
  kty: string;
  crv: string;
  x: string;
  kid: string;
  alg: typeof ALG;
  use: "sig";
}

export interface ActiveSigningKey {
  kid: string;
  privateKey: KeyObject;
}

interface GeneratedKeypair {
  kid: string;
  publicJwk: Record<string, unknown>;
  privatePkcs8: string;
}

/**
 * A fresh Ed25519 keypair, its RFC 7638 thumbprint, and the private half as
 * PKCS#8 PEM ready to be wrapped.
 *
 * The thumbprint is computed by `jose` rather than by hand: RFC 7638 hashes a
 * canonical JSON object containing exactly the required members in lexicographic
 * order, and "exactly the required members" is the part a hand-rolled version
 * gets wrong the day someone adds `alg` to the JWK it hashes.
 */
async function generateKeypair(): Promise<GeneratedKeypair> {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicJwk = publicKey.export({ format: "jwk" }) as Record<string, unknown>;
  const kid = await calculateJwkThumbprint(publicJwk, "sha256");
  const privatePkcs8 = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  return { kid, publicJwk, privatePkcs8 };
}

async function insertKey(
  tx: DbOrTx,
  status: "active" | "next",
): Promise<string> {
  const { kid, publicJwk, privatePkcs8 } = await generateKeypair();
  await tx.insert(signingKeys).values({
    id: newId("key"),
    kid,
    keyVersion: CURRENT_KEY_VERSION,
    alg: ALG,
    publicJwk,
    privateKeyEncrypted: encryptSecret(privatePkcs8, "signing", CURRENT_KEY_VERSION),
    status,
  });
  return kid;
}

/**
 * Serialize concurrent keyring writes.
 *
 * Two processes booting at once would otherwise each see an empty keyring and
 * each create an `active` key — and "which key is active" has a safe answer
 * only while there is one. A transaction-scoped advisory lock is the same tool
 * `scripts/db-migrate.mjs` uses, released by the transaction ending either way.
 */
async function lockKeyring(tx: DbOrTx): Promise<void> {
  await tx.execute(dsql`SELECT pg_advisory_xact_lock(hashtext('codefox-auth-keyring'))`);
}

/**
 * Bring the keyring to its steady state: exactly one `active` and one `next`.
 *
 * Idempotent and safe to call on every boot — the common case is two SELECTs
 * and no writes. Called lazily by issuance rather than by a migration, because
 * a migration that generates key material cannot be re-run against a restored
 * database without producing a second keyring.
 */
export async function ensureKeyring(db: DbOrTx): Promise<{ active: string; next: string }> {
  return db.transaction(async (tx) => {
    await lockKeyring(tx);

    const rows = await tx
      .select({ kid: signingKeys.kid, status: signingKeys.status })
      .from(signingKeys)
      .where(or(eq(signingKeys.status, "active"), eq(signingKeys.status, "next")));

    let active = rows.find((r) => r.status === "active")?.kid;
    let next = rows.find((r) => r.status === "next")?.kid;

    if (!active) {
      // A `next` with no `active` means a half-finished bootstrap, not a
      // rotation: promote it rather than minting a second key nobody published.
      if (next) {
        await tx
          .update(signingKeys)
          .set({ status: "active" })
          .where(eq(signingKeys.kid, next));
        active = next;
        next = undefined;
      } else {
        active = await insertKey(tx, "active");
      }
    }
    if (!next) next = await insertKey(tx, "next");

    return { active, next };
  });
}

/**
 * The key assertions are signed with right now.
 *
 * Throws when the keyring is empty rather than generating one inline: signing
 * is a hot path and a key created there would race with every other request.
 * Callers run {@link ensureKeyring} first.
 */
export async function activeSigningKey(db: DbOrTx): Promise<ActiveSigningKey> {
  const rows = await db
    .select({
      kid: signingKeys.kid,
      keyVersion: signingKeys.keyVersion,
      privateKeyEncrypted: signingKeys.privateKeyEncrypted,
    })
    .from(signingKeys)
    .where(eq(signingKeys.status, "active"))
    .limit(1);

  const row = rows[0];
  if (!row) throw new Error("signing keyring is empty");

  // A wrong key_version throws here (GCM's auth tag), it does not decrypt to
  // garbage — which is why the version is stored per row instead of assumed.
  const pem = decryptSecret(row.privateKeyEncrypted, "signing", row.keyVersion);
  return { kid: row.kid, privateKey: createPrivateKey(pem) };
}

/**
 * What `GET /.well-known/jwks.json` serves: `active` + `next`, plus any
 * `retired` key still inside its grace window.
 *
 * `now` is an argument so the grace boundary is testable without waiting eight
 * minutes, and so the same function answers "what is published" at any instant.
 */
export async function publishedJwks(db: DbOrTx, now: Date = new Date()): Promise<PublicJwk[]> {
  const graceStart = new Date(now.getTime() - RETIRED_KEY_GRACE_SECONDS * 1000);

  const rows = await db
    .select({
      kid: signingKeys.kid,
      status: signingKeys.status,
      publicJwk: signingKeys.publicJwk,
      retiredAt: signingKeys.retiredAt,
    })
    .from(signingKeys)
    .where(
      or(
        eq(signingKeys.status, "active"),
        eq(signingKeys.status, "next"),
        and(
          eq(signingKeys.status, "retired"),
          isNotNull(signingKeys.retiredAt),
          gt(signingKeys.retiredAt, graceStart),
        ),
      ),
    );

  return rows.map((row) => {
    const jwk = row.publicJwk as { kty?: unknown; crv?: unknown; x?: unknown };
    return {
      kty: String(jwk.kty),
      crv: String(jwk.crv),
      x: String(jwk.x),
      kid: row.kid,
      alg: ALG,
      use: "sig",
    } satisfies PublicJwk;
  });
}

/**
 * Rotate: `next` → `active`, `active` → `retired`, and a fresh `next`.
 *
 * A status flip and one INSERT. No consumer is redeployed, no consumer is even
 * notified: the key that starts signing was published as `next` well before
 * this ran, and the key that stops signing stays published for its grace
 * window so assertions already in flight still verify.
 */
export async function rotateKeys(
  db: DbOrTx,
  now: Date = new Date(),
): Promise<{ retired: string; active: string; next: string }> {
  return db.transaction(async (tx) => {
    await lockKeyring(tx);

    const rows = await tx
      .select({ kid: signingKeys.kid, status: signingKeys.status })
      .from(signingKeys)
      .where(or(eq(signingKeys.status, "active"), eq(signingKeys.status, "next")));

    const active = rows.find((r) => r.status === "active")?.kid;
    const next = rows.find((r) => r.status === "next")?.kid;
    if (!active || !next) {
      // Rotating without a published `next` would hand consumers a `kid` they
      // have never seen — the exact outage this design exists to prevent.
      throw new Error("cannot rotate: the keyring has no published next key");
    }

    await tx
      .update(signingKeys)
      .set({ status: "retired", retiredAt: now })
      .where(eq(signingKeys.kid, active));
    await tx.update(signingKeys).set({ status: "active" }).where(eq(signingKeys.kid, next));
    const fresh = await insertKey(tx, "next");

    return { retired: active, active: next, next: fresh };
  });
}
