import { createHash, createHmac } from "node:crypto";
import { createPurposeKeys } from "@codefox/shared/crypto/purpose-keys.ts";
import { createSecretbox, legacyPacked, type Secretbox } from "@codefox/shared/crypto/secretbox.ts";
import { atRestRoots } from "./crypto-core";

/**
 * Transcript text at rest (`transcript_segments.text`).
 *
 * KEYS. No new secret: both keys are purpose-derived (packages/shared
 * `createPurposeKeys`, HMAC-SHA256 of `codefox-arctic:<purpose>:v1`) from the
 * same at-rest root the calendar tokens use, `CALENDAR_TOKEN_KEY || AUTH_SECRET`
 * (lib/crypto-core.ts `atRestRoots`). `CALENDAR_TOKEN_KEY_PREVIOUS` is the
 * rotation half, exactly as for calendar tokens; the sweep (lib/db.ts
 * `sealTranscriptBatch`) re-seals every row under the new root, after which the
 * previous value can go. Lose the root and the text is gone.
 *
 * ROWS. Each row carries `key_id`, a short fingerprint of the key that sealed
 * it — never guessed from the text, so a line that happens to look like base64
 * is never mistaken for ciphertext:
 *   - NULL     written before this existed; plaintext, not in the search index
 *   - 'plain'  written with no root configured (dev); plaintext, indexed
 *   - <kid>    AES-256-GCM, the shared secretbox's `v1:<iv>:<tag>:<ciphertext>`, AAD =
 *              meeting id + segment id so a sealed line cannot be moved to another row.
 *              Rows sealed before the secretbox are base64url(iv | tag | ciphertext) and are
 *              still read; the sweep leaves a row already under the target key alone.
 * Reads accept all of them, so a database mid-sweep reads normally.
 *
 * SEARCH. There is no plaintext index. In its place `transcript_segments.bi_terms`
 * holds, per segment, the sorted, de-duplicated set of keyed hashes of its
 * words (HMAC, truncated to 64 bits), as a text[] under a GIN index, with no
 * positions. A copy of the database shows which segments share a word, not what
 * the word is, nor the order of words. Matching is whole-word AND (array
 * containment); a token like "don't" is two words, `don` and `t`, with no
 * adjacency between them.
 *
 * Pure (no server-only import) so it is unit-testable; only lib/db.ts calls it.
 */

const SERVICE_PREFIX = "codefox-arctic";
const KEY_VERSION = 1;
type Purpose = "transcript" | "transcript-index";

/** Written on rows stored without any root configured. */
export const PLAIN_KEY_ID = "plain";

/** A sealed row whose key is not in the ring, or whose ciphertext fails authentication. */
export class TranscriptKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TranscriptKeyError";
  }
}

interface RingKey {
  kid: string;
  seal: Buffer;
  index: Buffer;
  box: Secretbox;
}

function ringKey(root: string): RingKey {
  const keys = createPurposeKeys<Purpose>({
    secret: () => root,
    servicePrefix: SERVICE_PREFIX,
    keyVersion: KEY_VERSION,
  });
  const seal = keys.purposeKey("transcript");
  return {
    kid: createHash("sha256").update(seal).digest("hex").slice(0, 12),
    seal,
    index: keys.purposeKey("transcript-index"),
    box: createSecretbox({ key: () => seal, legacy: [legacyPacked("base64url")] }),
  };
}

// Derivation is two HMACs; memoised by root so a 500-row batch does not redo it.
const cache = new Map<string, RingKey>();
function cachedRingKey(root: string): RingKey {
  let k = cache.get(root);
  if (!k) {
    k = ringKey(root);
    cache.set(root, k);
  }
  return k;
}

/** Current key first, then the previous one during a rotation. Empty with no root. */
function ring(env: NodeJS.ProcessEnv = process.env): RingKey[] {
  const { current, previous } = atRestRoots(env);
  const out: RingKey[] = [];
  if (current) out.push(cachedRingKey(current));
  if (previous && previous !== current) out.push(cachedRingKey(previous));
  return out;
}

/** The `key_id` a fully swept row carries under the current configuration. */
export function targetKeyId(env: NodeJS.ProcessEnv = process.env): string {
  return ring(env)[0]?.kid ?? PLAIN_KEY_ID;
}

function aad(meetingId: string, segId: string): Buffer {
  return Buffer.from(`${meetingId}\0${segId}`, "utf8");
}

/** Seal one segment's text for storage. With no root configured it is stored as-is. */
export function sealTranscriptText(
  text: string,
  where: { meetingId: string; segId: string },
  env: NodeJS.ProcessEnv = process.env,
): { text: string; keyId: string } {
  const key = ring(env)[0];
  if (!key) return { text, keyId: PLAIN_KEY_ID };
  return { text: key.box.encryptSecret(text, aad(where.meetingId, where.segId)), keyId: key.kid };
}

/**
 * Read one stored segment's text. Plaintext rows (key_id NULL or 'plain') pass
 * through. A sealed row whose key is not configured, or that fails GCM
 * authentication, throws {@link TranscriptKeyError} — never a wrong plaintext.
 */
export function openTranscriptText(
  stored: string,
  keyId: string | null,
  where: { meetingId: string; segId: string },
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (keyId == null || keyId === PLAIN_KEY_ID) return stored;
  const key = ring(env).find((k) => k.kid === keyId);
  if (!key) {
    throw new TranscriptKeyError(
      `transcript sealed with key ${keyId}, which is not configured: CALENDAR_TOKEN_KEY/AUTH_SECRET changed ` +
        `without CALENDAR_TOKEN_KEY_PREVIOUS set to the old value`,
    );
  }
  try {
    return key.box.decryptSecret(stored, aad(where.meetingId, where.segId));
  } catch {
    throw new TranscriptKeyError(`transcript segment ${where.segId} failed authentication (tampered or corrupt)`);
  }
}

/**
 * Words as the old index saw them (`unicode61 remove_diacritics 2`): case-folded,
 * accents stripped, split on anything that is not a letter or digit.
 */
export function transcriptWords(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

// Plaintext rows (key_id 'plain') are indexed under a fixed key: their text is
// readable in the row anyway, so this key protects nothing and claims nothing.
const UNKEYED_INDEX = createHmac("sha256", "codefox-arctic:transcript-index:unkeyed").digest();

function term(indexKey: Buffer, word: string): string {
  return createHmac("sha256", indexKey).update(word, "utf8").digest("hex").slice(0, 16);
}

/** The blind-index row for a segment sealed with `keyId`: sorted, unique hashed terms. */
export function transcriptIndexTerms(
  text: string,
  keyId: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const indexKey = keyId === PLAIN_KEY_ID ? UNKEYED_INDEX : ring(env).find((k) => k.kid === keyId)?.index;
  if (!indexKey) throw new TranscriptKeyError(`no index key for ${keyId}`);
  return [...new Set(transcriptWords(text).map((w) => term(indexKey, w)))].sort().join(" ");
}

/**
 * The blind-index terms a search must find, one set per key a row may be
 * indexed under — current, previous (mid-rotation) and unkeyed (rows written
 * with no root) — or null when the query has no words. A segment matches when
 * its `bi_terms` contains every term of any one set (lib/search.ts).
 */
export function transcriptIndexTermSets(q: string, env: NodeJS.ProcessEnv = process.env): string[][] | null {
  const words = [...new Set(transcriptWords(q))];
  if (words.length === 0) return null;
  const keys = [...ring(env).map((k) => k.index), UNKEYED_INDEX];
  return keys.map((k) => [...new Set(words.map((w) => term(k, w)))].sort());
}
