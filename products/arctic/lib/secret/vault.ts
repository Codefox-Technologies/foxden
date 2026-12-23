/**
 * In the browser only; pure WebCrypto. Each person has one random vault key, never sent in the clear, that
 * seals every encrypted meeting (AES-256-GCM, with the meeting's id as AAD, so a blob cannot be moved to
 * another row).
 * The server keeps the vault key only wrapped: by each passkey's PRF output (HKDF), and by the recovery code
 * (PBKDF2-SHA256, 600 000 iterations). Nothing it holds opens anything. Losing every passkey and the code
 * loses the meetings: that is the promise, not a bug.
 */

export const VAULT_VERSION = 1;
/** Never change it: a synced passkey must give the same output on every device. */
export const PRF_SALT_LABEL = "arctic-secret-vault-v1";
export const RECOVERY_ITERATIONS = 600_000;

const enc = new TextEncoder();
const dec = new TextDecoder();

export const b64 = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export const unb64 = (text: string): Uint8Array<ArrayBuffer> => {
  const s = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};

const random = (n: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(n));

export async function prfSalt(): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(PRF_SALT_LABEL)));
}

/** `iv(12) || ciphertext+tag`, base64url. */
async function seal(key: CryptoKey, plain: Uint8Array<ArrayBuffer>, aad: string): Promise<string> {
  const iv = random(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, key, plain));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return b64(out);
}

/** Throws when the key is wrong or the blob was changed: never a wrong plaintext. */
async function open(key: CryptoKey, sealed: string, aad: string): Promise<Uint8Array<ArrayBuffer>> {
  const raw = unb64(sealed);
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12), additionalData: enc.encode(aad) }, key, raw.slice(12)),
  );
}

const aesKey = (raw: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);

export async function keyFromPrf(prfOutput: BufferSource): Promise<CryptoKey> {
  const ikm = await crypto.subtle.importKey("raw", prfOutput, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode("arctic secret vault wrap v1") },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Spaces, dashes and case do not matter. */
export async function keyFromRecoveryCode(code: string, salt: Uint8Array<ArrayBuffer>, iterations = RECOVERY_ITERATIONS): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", enc.encode(normalizeRecoveryCode(code)), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Crockford base32: no I, L, O or U to misread. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** 130 bits as 26 characters in groups of four: `7K2M-...`. */
export function newRecoveryCode(): string {
  const bytes = random(17);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5 && out.length < 26) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out.match(/.{1,4}/g)!.join("-");
}

export function normalizeRecoveryCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/[\s-]+/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
}

/** A bare hostname, as WebAuthn's RP ID is: no scheme, port or path. */
export const RP_ID = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** `credentialId` is base64url, as WebAuthn's `rawId`. */
export interface VaultPasskey {
  credentialId: string;
  wrapped: string;
  addedAt: string;
  /**
   * The RP ID it was made for. Plain, not secret. Missing on a passkey made earlier, which was made at
   * the configured RP ID if there is one, else at the address it was opened on (./client.ts `effectiveRpId`).
   */
  rpId?: string;
}

/** Wrapped copies of the vault key, and nothing that unwraps them. */
export interface VaultRecord {
  v: typeof VAULT_VERSION;
  passkeys: VaultPasskey[];
  recovery: { salt: string; iterations: number; wrapped: string };
  /** Sealed under the vault key: proves an unwrap gave the right key before anything is opened with it. */
  check: string;
}

/** In memory only. */
export interface OpenVault {
  key: CryptoKey;
  /** Kept only to wrap it for a new passkey; dropped on lock. */
  raw: Uint8Array<ArrayBuffer>;
}

const wrapAad = (userId: string, how: string) => `arctic-vault:${userId}:${how}`;
const CHECK = "arctic secret vault";

/** Also opened by a new recovery code, returned once. */
export async function createVault(
  userId: string,
  passkey: { credentialId: string; prfOutput: BufferSource; rpId: string },
): Promise<{ record: VaultRecord; recoveryCode: string; vault: OpenVault }> {
  const raw = random(32);
  const key = await aesKey(raw);
  const recoveryCode = newRecoveryCode();
  const salt = random(16);
  const record: VaultRecord = {
    v: VAULT_VERSION,
    passkeys: [
      {
        credentialId: passkey.credentialId,
        wrapped: await seal(await keyFromPrf(passkey.prfOutput), raw, wrapAad(userId, `passkey:${passkey.credentialId}`)),
        addedAt: new Date().toISOString(),
        rpId: passkey.rpId,
      },
    ],
    recovery: {
      salt: b64(salt),
      iterations: RECOVERY_ITERATIONS,
      wrapped: await seal(await keyFromRecoveryCode(recoveryCode, salt), raw, wrapAad(userId, "recovery")),
    },
    check: await seal(key, enc.encode(CHECK), "arctic-vault-check"),
  };
  return { record, recoveryCode, vault: { key, raw } };
}

export class VaultLockedError extends Error {}

async function finishOpen(raw: Uint8Array<ArrayBuffer>, record: VaultRecord): Promise<OpenVault> {
  const key = await aesKey(raw);
  const check = dec.decode(await open(key, record.check, "arctic-vault-check").catch(() => new Uint8Array()));
  if (check !== CHECK) throw new VaultLockedError("That key doesn't open this vault.");
  return { key, raw };
}

export async function openWithPasskey(userId: string, record: VaultRecord, credentialId: string, prfOutput: BufferSource): Promise<OpenVault> {
  const entry = record.passkeys.find((p) => p.credentialId === credentialId);
  if (!entry) throw new VaultLockedError("This passkey isn't one of the keys to your encrypted meetings.");
  const raw = await open(await keyFromPrf(prfOutput), entry.wrapped, wrapAad(userId, `passkey:${credentialId}`)).catch(() => {
    throw new VaultLockedError("This passkey didn't open your encrypted meetings.");
  });
  return finishOpen(raw, record);
}

export async function openWithRecoveryCode(userId: string, record: VaultRecord, code: string): Promise<OpenVault> {
  const { salt, iterations, wrapped } = record.recovery;
  const raw = await open(await keyFromRecoveryCode(code, unb64(salt), iterations), wrapped, wrapAad(userId, "recovery")).catch(() => {
    throw new VaultLockedError("That recovery code is not the right one.");
  });
  return finishOpen(raw, record);
}

export async function addPasskey(
  userId: string,
  record: VaultRecord,
  vault: OpenVault,
  credentialId: string,
  prfOutput: BufferSource,
  rpId: string,
): Promise<VaultRecord> {
  const wrapped = await seal(await keyFromPrf(prfOutput), vault.raw, wrapAad(userId, `passkey:${credentialId}`));
  return {
    ...record,
    passkeys: [...record.passkeys.filter((p) => p.credentialId !== credentialId), { credentialId, wrapped, addedAt: new Date().toISOString(), rpId }],
  };
}

/** The new code is returned once; the old one stops working. */
export async function replaceRecoveryCode(userId: string, record: VaultRecord, vault: OpenVault): Promise<{ record: VaultRecord; recoveryCode: string }> {
  const recoveryCode = newRecoveryCode();
  const salt = random(16);
  return {
    recoveryCode,
    record: {
      ...record,
      recovery: {
        salt: b64(salt),
        iterations: RECOVERY_ITERATIONS,
        wrapped: await seal(await keyFromRecoveryCode(recoveryCode, salt), vault.raw, wrapAad(userId, "recovery")),
      },
    },
  };
}

/** `part` keeps the list's header and the full body apart. */
export async function sealJson(vault: OpenVault, meetingId: string, part: "head" | "body", value: unknown): Promise<string> {
  return seal(vault.key, enc.encode(JSON.stringify(value)), `arctic-secret:${meetingId}:${part}`);
}

export async function openJson<T>(vault: OpenVault, meetingId: string, part: "head" | "body", sealed: string): Promise<T> {
  return JSON.parse(dec.decode(await open(vault.key, sealed, `arctic-secret:${meetingId}:${part}`))) as T;
}

/** Before anything trusts what the server hands back. */
export function isVaultRecord(v: unknown): v is VaultRecord {
  const r = v as VaultRecord;
  return (
    !!r &&
    r.v === VAULT_VERSION &&
    Array.isArray(r.passkeys) &&
    r.passkeys.every(
      (p) =>
        typeof p?.credentialId === "string" &&
        typeof p?.wrapped === "string" &&
        (p.rpId === undefined || (typeof p.rpId === "string" && RP_ID.test(p.rpId))),
    ) &&
    typeof r.recovery?.salt === "string" &&
    typeof r.recovery?.wrapped === "string" &&
    Number.isInteger(r.recovery?.iterations) &&
    typeof r.check === "string"
  );
}
