import { createPrivateKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { calculateJwkThumbprint } from "jose";
import { and, eq, gt, isNotNull, or, sql as dsql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { signingKeys } from "@/db/schema";
import { CURRENT_KEY_VERSION, decryptSecret, encryptSecret } from "@/common/crypto";
import { newId } from "@/common/ids";
import { RETIRED_KEY_GRACE_SECONDS } from "@/modules/oidc/validation";

/**
 * `kid` names the public key in the JWKS; `key_version` names the `APP_SECRET`-derived key that wrapped the
 * private half. Never conflate them (see `db/schema/keys.ts`).
 * Rotation needs no consumer redeploy only because `next` is published *before* it ever signs, so consumers
 * have already cached it.
 */

/** Ed25519 and nothing else: a second algorithm is what confusion attacks need. */
const ALG = "EdDSA" as const;

/** `alg` and `use` are advisory; `kid` is what a verifier matches. */
interface PublicJwk {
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
 * `jose` computes the thumbprint: RFC 7638 hashes exactly the required members in order, which a hand-written
 * version gets wrong.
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
 * Two processes booting at once would each see an empty keyring and each create an `active` key. A
 * transaction-scoped advisory lock.
 */
async function lockKeyring(tx: DbOrTx): Promise<void> {
  await tx.execute(dsql`SELECT pg_advisory_xact_lock(hashtext('codefox-auth-keyring'))`);
}

/**
 * Exactly one `active` and one `next`. Idempotent. Called by issuance and not by a migration, which would make
 * a second keyring on a restored database.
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
      // A `next` with no `active` is a half-finished bootstrap: promote it, never mint a second key nobody
      // published.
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
 * Throws when the keyring is empty: a key created on this hot path would race. Callers run {@link
 * ensureKeyring} first.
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

  // A wrong key_version throws here (GCM's auth tag); it does not decrypt to garbage.
  const pem = decryptSecret(row.privateKeyEncrypted, "signing", row.keyVersion);
  return { kid: row.kid, privateKey: createPrivateKey(pem) };
}

/**
 * `active`, `next`, and any `retired` key inside its grace window. `now` is an argument so the boundary can be
 * tested.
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
 * The key that starts signing was published as `next` well before, and the one that stops stays published for
 * its grace window, so assertions in flight still verify.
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
      // Without a published `next`, consumers would get a `kid` they have never seen.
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
