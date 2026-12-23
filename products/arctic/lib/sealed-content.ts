import { createHash, createHmac } from "node:crypto";
import { createPurposeKeys } from "@codefox/shared/crypto/purpose-keys.ts";
import { createSecretbox, type Secretbox } from "@codefox/shared/crypto/secretbox.ts";
import { atRestRoots } from "./crypto-core";
import { PLAIN_KEY_ID, transcriptWords } from "./transcript-crypto";

/**
 * Seals a private meeting's content (`meeting`) and every chat message's text (`chat`). Keys derive from the
 * at-rest root (`CALENDAR_TOKEN_KEY || AUTH_SECRET`, with `CALENDAR_TOKEN_KEY_PREVIOUS` in a rotation), and
 * each scope has its own, so a hash in one table says nothing about another. Lose the root and the content is
 * gone.
 * A row carries the id of its key: NULL is not sealed, 'plain' is no root configured. The row's identity is
 * bound in, so a blob cannot be moved. A row that cannot be opened throws {@link SealedContentError}: never a
 * wrong text, and no writer may turn it into empty content. Search matches whole words by keyed hash
 * (`bi_terms`): there is never a plaintext index.
 */

const SERVICE_PREFIX = "codefox-arctic";
const KEY_VERSION = 1;

export type SealScope = "meeting" | "chat";
type Purpose = "meeting" | "meeting-index" | "chat" | "chat-index";

/** Its key is not configured, or it fails authentication. */
export class SealedContentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SealedContentError";
  }
}

interface RingKey {
  kid: string;
  index: Buffer;
  box: Secretbox;
}

function ringKey(scope: SealScope, root: string): RingKey {
  const keys = createPurposeKeys<Purpose>({
    secret: () => root,
    servicePrefix: SERVICE_PREFIX,
    keyVersion: KEY_VERSION,
  });
  const seal = keys.purposeKey(scope);
  return {
    kid: createHash("sha256").update(seal).digest("hex").slice(0, 12),
    index: keys.purposeKey(`${scope}-index` as Purpose),
    box: createSecretbox({ key: () => seal }),
  };
}

const cache = new Map<string, RingKey>();
function cachedRingKey(scope: SealScope, root: string): RingKey {
  const id = `${scope}\0${root}`;
  let k = cache.get(id);
  if (!k) {
    k = ringKey(scope, root);
    cache.set(id, k);
  }
  return k;
}

/** Current key first. Empty with no root. */
function ring(scope: SealScope, env: NodeJS.ProcessEnv): RingKey[] {
  const { current, previous } = atRestRoots(env);
  const out: RingKey[] = [];
  if (current) out.push(cachedRingKey(scope, current));
  if (previous && previous !== current) out.push(cachedRingKey(scope, previous));
  return out;
}

export function sealTargetKeyId(scope: SealScope, env: NodeJS.ProcessEnv = process.env): string {
  return ring(scope, env)[0]?.kid ?? PLAIN_KEY_ID;
}

/** The ring's, and 'plain'. */
export function knownSealKeyIds(scope: SealScope, env: NodeJS.ProcessEnv = process.env): string[] {
  return [...ring(scope, env).map((k) => k.kid), PLAIN_KEY_ID];
}

const aadOf = (scope: SealScope, parts: readonly string[]): Buffer => Buffer.from([scope, ...parts].join("\0"), "utf8");

/** With no root it is stored as it is, under 'plain'. */
export function sealContent(
  scope: SealScope,
  plaintext: string,
  aad: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): { text: string; keyId: string } {
  const key = ring(scope, env)[0];
  if (!key) return { text: plaintext, keyId: PLAIN_KEY_ID };
  return { text: key.box.encryptSecret(plaintext, aadOf(scope, aad)), keyId: key.kid };
}

/** 'plain' passes through. Anything that cannot be opened throws {@link SealedContentError}. */
export function openContent(
  scope: SealScope,
  stored: string,
  keyId: string,
  aad: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (keyId === PLAIN_KEY_ID) return stored;
  const key = ring(scope, env).find((k) => k.kid === keyId);
  if (!key) {
    throw new SealedContentError(
      `${scope} content sealed with key ${keyId}, which is not configured: CALENDAR_TOKEN_KEY/AUTH_SECRET changed ` +
        `without CALENDAR_TOKEN_KEY_PREVIOUS set to the old value`,
    );
  }
  try {
    return key.box.decryptSecret(stored, aadOf(scope, aad));
  } catch {
    throw new SealedContentError(`${scope} content ${aad.join("/")} failed authentication (tampered or corrupt)`);
  }
}

// A fixed key for plain rows: their text is readable anyway, so it protects nothing.
const unkeyed = (scope: SealScope) => createHmac("sha256", `codefox-arctic:${scope}-index:unkeyed`).digest();

function term(indexKey: Buffer, word: string): string {
  return createHmac("sha256", indexKey).update(word, "utf8").digest("hex").slice(0, 16);
}

export function contentIndexTerms(
  scope: SealScope,
  text: string,
  keyId: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const indexKey = keyId === PLAIN_KEY_ID ? unkeyed(scope) : ring(scope, env).find((k) => k.kid === keyId)?.index;
  if (!indexKey) throw new SealedContentError(`no ${scope} index key for ${keyId}`);
  return [...new Set(transcriptWords(text).map((w) => term(indexKey, w)))].sort();
}

/**
 * One set per key a row may be indexed under, or null when the query has no words. A row matches when it has
 * every term of any one set.
 */
export function contentIndexTermSets(
  scope: SealScope,
  q: string,
  env: NodeJS.ProcessEnv = process.env,
): string[][] | null {
  const words = [...new Set(transcriptWords(q))];
  if (words.length === 0) return null;
  const keys = [...ring(scope, env).map((k) => k.index), unkeyed(scope)];
  return keys.map((k) => [...new Set(words.map((w) => term(k, w)))].sort());
}
