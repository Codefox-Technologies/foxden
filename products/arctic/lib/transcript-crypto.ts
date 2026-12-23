import { createHash, createHmac } from "node:crypto";
import { createPurposeKeys } from "@codefox/shared/crypto/purpose-keys.ts";
import { createSecretbox, legacyPacked, type Secretbox } from "@codefox/shared/crypto/secretbox.ts";
import { atRestRoots } from "./crypto-core";

/**
 * Keys derive from the at-rest root (`CALENDAR_TOKEN_KEY || AUTH_SECRET`, with `CALENDAR_TOKEN_KEY_PREVIOUS`
 * in a rotation). Lose the root and the text is gone.
 * `key_id` says how a row is stored, never guessed from the text: NULL is plaintext from before encryption,
 * not in the index; 'plain' was written with no root, readable and indexed; otherwise AES-256-GCM, bound to
 * the meeting and segment id so a line cannot be moved to another row. Rows from before the `v1:` form are
 * still read.
 * There is never a plaintext index: `bi_terms` holds sorted keyed hashes of a segment's words, with no
 * positions. Search matches whole words, all of them required.
 */

const SERVICE_PREFIX = "codefox-arctic";
const KEY_VERSION = 1;
type Purpose = "transcript" | "transcript-index";

/** Stored with no root configured. */
export const PLAIN_KEY_ID = "plain";

/** Its key is not in the ring, or it fails authentication. */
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

// Memoised so a 500-row batch does not derive it each time.
const cache = new Map<string, RingKey>();
function cachedRingKey(root: string): RingKey {
  let k = cache.get(root);
  if (!k) {
    k = ringKey(root);
    cache.set(root, k);
  }
  return k;
}

/** Current key first. Empty with no root. */
function ring(env: NodeJS.ProcessEnv = process.env): RingKey[] {
  const { current, previous } = atRestRoots(env);
  const out: RingKey[] = [];
  if (current) out.push(cachedRingKey(current));
  if (previous && previous !== current) out.push(cachedRingKey(previous));
  return out;
}

export function targetKeyId(env: NodeJS.ProcessEnv = process.env): string {
  return ring(env)[0]?.kid ?? PLAIN_KEY_ID;
}

function aad(meetingId: string, segId: string): Buffer {
  return Buffer.from(`${meetingId}\0${segId}`, "utf8");
}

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
 * Plaintext rows pass through. One that cannot be opened throws {@link TranscriptKeyError}: never a wrong
 * text.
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

/** Lower case, accents stripped, split on anything that is not a letter or digit. */
export function transcriptWords(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

// A fixed key for plaintext rows: their text is readable anyway, so it protects nothing.
const UNKEYED_INDEX = createHmac("sha256", "codefox-arctic:transcript-index:unkeyed").digest();

function term(indexKey: Buffer, word: string): string {
  return createHmac("sha256", indexKey).update(word, "utf8").digest("hex").slice(0, 16);
}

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
 * One set per key a row may be indexed under, or null when the query has no words. A segment matches when it
 * has every term of any one set.
 */
export function transcriptIndexTermSets(q: string, env: NodeJS.ProcessEnv = process.env): string[][] | null {
  const words = [...new Set(transcriptWords(q))];
  if (words.length === 0) return null;
  const keys = [...ring(env).map((k) => k.index), UNKEYED_INDEX];
  return keys.map((k) => [...new Set(words.map((w) => term(k, w)))].sort());
}
