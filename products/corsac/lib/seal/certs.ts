import "reflect-metadata"; // @peculiar/x509 (tsyringe) needs a Reflect polyfill loaded first
import { createHash, randomBytes } from "node:crypto";
import * as x509 from "@peculiar/x509";
import * as asn1js from "asn1js";
import { asc, isNull, sql as dsql } from "drizzle-orm";
import * as pkijs from "pkijs";
import { encryptSecret, decryptSecret } from "@/lib/crypto/secretbox";
import { env } from "@/lib/config/env";
import { settledOrgName } from "@/lib/config/org";
import type { Db, DbOrTx } from "@/lib/db/client";
import { isUniqueViolation } from "@codefox/shared/http/action";
import { sealCertificates } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import "./pkijs-engine";

/**
 * Instance seal certificate — the identity every sealed PDF is signed
 * with (spec §6). First boot generates a self-signed RSA-3072 cert; the
 * private key is stored secretboxed under APP_SECRET, never in plaintext.
 * The self-made one names the company, and is renewed when the company's name
 * changes (product owner); an imported P12 is never touched.
 */

export type SealCert = {
  id: string;
  certificatePem: string;
  fingerprintSha256: string;
  privateKeyPem: string;
};

export type SealCertRow = typeof sealCertificates.$inferSelect;

const TEN_YEARS = 10;

/** The subject a self-made seal certificate carries for the company's name. */
const subjectFor = (orgName: string) => `${orgName} via Corsac Sign`;

/**
 * Whether the active certificate is a self-made one whose name is no longer the company's. An imported P12 is the
 * customer's own identity and never renewed; an unknown name (Admin connected and not answered yet) renews nothing.
 */
function renameDue(row: SealCertRow, orgName: string | null): boolean {
  if (row.source !== "generated" || !orgName) return false;
  return new x509.X509Certificate(row.certificatePem).subjectName.getField("CN")[0] !== subjectFor(orgName);
}

async function generateSealCertificate(orgName: string): Promise<{
  certificatePem: string;
  privateKeyPem: string;
  fingerprintSha256: string;
}> {
  const alg = {
    name: "RSASSA-PKCS1-v1_5",
    hash: "SHA-256",
    publicExponent: new Uint8Array([1, 0, 1]),
    modulusLength: 3072,
  };
  const keys = (await crypto.subtle.generateKey(alg, true, ["sign", "verify"])) as CryptoKeyPair;

  const notBefore = new Date();
  const notAfter = new Date(notBefore);
  notAfter.setFullYear(notAfter.getFullYear() + TEN_YEARS);

  const serial = randomBytes(16);
  serial[0] &= 0x7f; // keep the serial positive

  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: serial.toString("hex"),
    name: [{ CN: [subjectFor(orgName)] }],
    notBefore,
    notAfter,
    signingAlgorithm: alg,
    keys,
    extensions: [
      new x509.KeyUsagesExtension(
        x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.nonRepudiation,
        true,
      ),
    ],
  });

  const pkcs8 = await crypto.subtle.exportKey("pkcs8", keys.privateKey);
  return {
    certificatePem: cert.toString("pem"),
    privateKeyPem: x509.PemConverter.encode(pkcs8, "PRIVATE KEY"),
    fingerprintSha256: createHash("sha256").update(Buffer.from(cert.rawData)).digest("hex"),
  };
}

function toSealCert(row: SealCertRow): SealCert {
  return {
    id: row.id,
    certificatePem: row.certificatePem,
    fingerprintSha256: row.fingerprintSha256,
    privateKeyPem: decryptSecret(row.encryptedKeyPem),
  };
}

/** Earliest active row (activeTo null), or undefined. */
async function activeRow(db: DbOrTx): Promise<SealCertRow | undefined> {
  const rows = await db
    .select()
    .from(sealCertificates)
    .where(isNull(sealCertificates.activeTo))
    .orderBy(asc(sealCertificates.activeFrom))
    .limit(1);
  return rows[0];
}

/**
 * Return the active seal certificate, generating it on first boot.
 *
 * Concurrency: two concurrent first calls generate DIFFERENT keypairs, so
 * the unique fingerprint never collides and can't arbitrate the race.
 * Instead the insert runs inside a transaction holding
 * pg_advisory_xact_lock(hashtext('corsac_seal_cert')): the loser blocks on
 * the lock, re-checks after the winner commits, and returns the winner's
 * row — exactly one row survives a race. The pre-check outside the
 * transaction keeps every later call lock-free.
 *
 * Renewal is the same path: when the company's name (`settledOrgName`) is no
 * longer the one a self-made active certificate carries, a new one is made
 * with it and the old one retires in the same transaction, exactly as an
 * import rotates (closed where the new one opens, never deleted), so every
 * document sealed under it keeps verifying.
 */
export async function ensureSealCertificate(db: Db, orgName: string | null = settledOrgName()): Promise<SealCert> {
  const existing = await activeRow(db);
  if (existing && !renameDue(existing, orgName)) return toSealCert(existing);

  // Keygen is slow (RSA-3072) — do it outside the lock; a losing racer
  // simply discards its keypair.
  const generated = await generateSealCertificate(orgName ?? env().ORG_NAME);

  return db.transaction(async (tx) => {
    await tx.execute(dsql`select pg_advisory_xact_lock(hashtext('corsac_seal_cert'))`);
    const winner = await activeRow(tx);
    if (winner && !renameDue(winner, orgName)) return toSealCert(winner);
    const id = newId("crt");
    const at = new Date();
    if (winner) await tx.update(sealCertificates).set({ activeTo: at }).where(isNull(sealCertificates.activeTo));
    await tx.insert(sealCertificates).values({
      id,
      certificatePem: generated.certificatePem,
      encryptedKeyPem: encryptSecret(generated.privateKeyPem),
      fingerprintSha256: generated.fingerprintSha256,
      source: "generated",
      activeFrom: at,
    });
    return {
      id,
      certificatePem: generated.certificatePem,
      fingerprintSha256: generated.fingerprintSha256,
      privateKeyPem: generated.privateKeyPem,
    };
  });
}

/**
 * Round-trip proof that APP_SECRET is the secret this database was encrypted
 * under: open the active certificate's `encrypted_key_pem` and check a private
 * key really came back.
 *
 * This is a NAMED cause, not a new detection. `ensureSealCertificate` already
 * decrypts the row it returns (`toSealCert`), so a wrong APP_SECRET does throw
 * there and healthz already reports `sealCert: false` — indistinguishably from
 * missing migrations, an unreachable table, or a failed keygen. Those four
 * share one symptom and no fix. `secretOk: false` says which one it is, and it
 * is what the escrow procedure (runbook §6) and deploy/healthcheck.sh key on.
 *
 * False rather than throwing when the box will not open: a GCM auth failure IS
 * the answer this asks for, not an error.
 */
export async function sealKeyDecrypts(db: DbOrTx): Promise<boolean> {
  const row = await activeRow(db);
  if (!row) return false;
  try {
    return decryptSecret(row.encryptedKeyPem).includes("PRIVATE KEY");
  } catch {
    return false;
  }
}

/** All rows, oldest first — for verifying historical seals. */
export async function listSealCertificates(db: DbOrTx): Promise<SealCertRow[]> {
  return db.select().from(sealCertificates).orderBy(asc(sealCertificates.activeFrom));
}

/** A P12 the instance refused to install — the message is admin-facing. */
export class InvalidP12Error extends Error {}

/** Spec §6: a seal identity must be allowed to sign, and say so on its face. */
const SIGNING_USAGES = x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.nonRepudiation;

/** rsaEncryption. CadesSigner imports RSASSA-PKCS1-v1_5 keys and nothing else. */
const OID_RSA_ENCRYPTION = "1.2.840.113549.1.1.1";

/** pkijs declares the key-bag decryptor protected; it is still the way in. */
interface ShroudedKeyBag {
  parsedValue?: pkijs.PrivateKeyInfo;
  parseInternalValues(parameters: { password: ArrayBuffer }): Promise<void>;
}

/**
 * Decrypt a PKCS#12 and return the first certificate + private key it
 * carries, as DER. Every failure here — malformed file, wrong passphrase,
 * unsupported bag encryption — is bad input; the caller maps them all to
 * one InvalidP12Error, which never echoes the passphrase.
 */
async function readP12(
  p12: Buffer,
  passphrase: string,
): Promise<{ certDer?: ArrayBuffer; pkcs8?: ArrayBuffer; keyAlgorithmId?: string }> {
  const password = new TextEncoder().encode(passphrase).buffer as ArrayBuffer;
  const pfx = pkijs.PFX.fromBER(new Uint8Array(p12));
  await pfx.parseInternalValues({ password, checkIntegrity: true });
  const authSafe = pfx.parsedValue?.authenticatedSafe;
  if (!authSafe) throw new Error("PKCS#12 carries no authenticated safe");
  await authSafe.parseInternalValues({
    safeContents: authSafe.safeContents.map(() => ({ password })),
  });

  let certDer: ArrayBuffer | undefined;
  let pkcs8: ArrayBuffer | undefined;
  let keyAlgorithmId: string | undefined;
  for (const content of authSafe.parsedValue?.safeContents ?? []) {
    for (const bag of content.value.safeBags) {
      const value = bag.bagValue;
      if (!certDer && value instanceof pkijs.CertBag) {
        const { certValue } = value;
        if (certValue instanceof asn1js.OctetString) certDer = certValue.getValue();
      }
      if (!pkcs8 && value instanceof pkijs.PKCS8ShroudedKeyBag) {
        const shrouded = value as unknown as ShroudedKeyBag;
        await shrouded.parseInternalValues({ password });
        pkcs8 = shrouded.parsedValue?.toSchema().toBER(false);
        keyAlgorithmId = shrouded.parsedValue?.privateKeyAlgorithm.algorithmId;
      }
    }
  }
  return { certDer, pkcs8, keyAlgorithmId };
}

/**
 * Install a bring-your-own PKCS#12 as the seal identity (spec §13).
 *
 * Rotation is one transaction under the same advisory lock as first-boot
 * generation: the active row is closed at the instant the new row opens, so
 * exactly one certificate is ever active — and nothing is deleted, because
 * `listSealCertificates` is how already-sealed artifacts keep resolving
 * their signer after a rotation.
 */
export async function importSealCertificateP12(
  db: Db,
  p12: Buffer,
  passphrase: string,
): Promise<SealCertRow> {
  let parsed: Awaited<ReturnType<typeof readP12>>;
  try {
    parsed = await readP12(p12, passphrase);
  } catch {
    throw new InvalidP12Error("Could not read this P12: check the file and its passphrase");
  }
  if (!parsed.certDer || !parsed.pkcs8) {
    throw new InvalidP12Error("This P12 carries no certificate and private key pair");
  }

  const cert = new x509.X509Certificate(parsed.certDer);
  const usages = cert.getExtension(x509.KeyUsagesExtension)?.usages ?? 0;
  if (!(usages & SIGNING_USAGES)) {
    throw new InvalidP12Error(
      "This certificate's KeyUsage does not permit signing: it needs digitalSignature or nonRepudiation",
    );
  }
  // Refuse an expired or not-yet-valid cert at import: caught here, rotation is
  // immediate; missed here, every seal after notAfter is signed with an expired
  // cert and external validators (EU DSS, Adobe) flag every artifact.
  const now = new Date();
  if (cert.notBefore > now || cert.notAfter < now) {
    throw new InvalidP12Error(
      "This certificate is expired or not yet valid: its validity window does not include today",
    );
  }
  // Caught here rather than at seal time: rotation is immediate, so a key the
  // signer cannot import would take every later seal down with it.
  if (parsed.keyAlgorithmId !== OID_RSA_ENCRYPTION) {
    throw new InvalidP12Error(
      "This P12's private key is not RSA: the seal signer signs with RSA keys only",
    );
  }

  const at = new Date();
  const values = {
    id: newId("crt"),
    certificatePem: cert.toString("pem"),
    encryptedKeyPem: encryptSecret(x509.PemConverter.encode(parsed.pkcs8, "PRIVATE KEY")),
    fingerprintSha256: createHash("sha256").update(Buffer.from(cert.rawData)).digest("hex"),
    source: "byo_p12",
    activeFrom: at,
  };

  try {
    return await db.transaction(async (tx) => {
      await tx.execute(dsql`select pg_advisory_xact_lock(hashtext('corsac_seal_cert'))`);
      await tx
        .update(sealCertificates)
        .set({ activeTo: at })
        .where(isNull(sealCertificates.activeTo));
      const [inserted] = await tx.insert(sealCertificates).values(values).returning();
      return inserted!;
    });
  } catch (e) {
    // The unique fingerprint aborts the whole transaction, so the previous
    // certificate is still active — re-uploading is a no-op, not an outage.
    if (isUniqueViolation(e)) throw new InvalidP12Error("This certificate is already installed");
    throw e;
  }
}
