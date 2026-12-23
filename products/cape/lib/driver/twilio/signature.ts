import { createHash, createHmac } from "node:crypto";
import { validateBody, validateRequest } from "twilio";
import { version as twilioVersion } from "twilio/package.json";

/**
 * Twilio request signatures (`05` v3 OB-6, [T15]).
 *
 * Twilio signs with HMAC-SHA1 keyed by the **account auth token** — the
 * account's root credential, which is why `05` EX-6 puts this verifier inside
 * the executor's trust zone and nothing else may read that secret.
 *
 * **The canonicalisation is the vendor's, not ours.** A first cut of this file
 * reimplemented it and got two things wrong that no unit test of ours could
 * have caught, because both are facts about Twilio's side:
 *
 *  - **Repeated parameter names.** Twilio's signer deduplicates and sorts the
 *    values and repeats the *name* for each one (`Tag=b&Tag=a&Tag=b` signs as
 *    `TagaTagb`). Joining repeats with a comma instead makes a genuine single
 *    value `SpeechResult=yes,no` produce the same signed string as the pair
 *    `SpeechResult=yes&SpeechResult=no` — so a captured signature over the
 *    single value validates for the split pair, and a downstream `.get()` then
 *    reads `yes`. That is a signature-integrity defect, not a compatibility
 *    nicety.
 *  - **Ports and query encoding.** Twilio's own validator tries four spellings
 *    of the URL — with and without the port, and with the legacy querystring
 *    encoding as well as `new URL()`'s — with the comment *"signature
 *    generation on the back end is inconsistent"*. Any single reconstruction
 *    rejects genuine requests.
 *
 * So the signing and comparison are delegated to the installed SDK. What stays
 * ours is the one thing the SDK cannot do for us and the one OB-6 is actually
 * about: **the URL is rebuilt from our own configured base**, never from `Host`
 * or `X-Forwarded-*`. Behind nginx those are attacker-settable, and a verifier
 * that trusts them validates a signature over a URL the attacker chose.
 */

type SignatureFailure =
  | "no_signature"
  | "no_credentials"
  | "bad_signature"
  | "body_hash_missing"
  | "body_hash_mismatch";

export type SignatureResult =
  | { valid: true; keyUsed: "current" | "previous" }
  | { valid: false; reason: SignatureFailure };

export interface SignatureInput {
  /** Configured public base, e.g. `https://calls.codefox.ai`. Never request-derived. */
  baseUrl: string;
  /** The shared address this Cape answered at before moving to its own domain (`sharedBaseUrl`), also accepted. Never request-derived. */
  sharedBaseUrl?: string | null;
  /** Request path exactly as Twilio fetched it, e.g. `/api/voice/incoming`. */
  path: string;
  /** Raw query string without `?`, or "". */
  query: string;
  /** Preserve a bare query delimiter when the request URL carries one (9L A4). */
  hasQuery?: boolean;
  /** `X-Twilio-Signature`. */
  signature: string | null;
  /**
   * Auth tokens to accept. During a rotation Twilio keeps signing with the
   * primary until the secondary is promoted, so we accept {current, previous}
   * for a bounded window after promotion rather than taking an outage.
   */
  authTokens: { current: string; previous?: string };
  /** Parsed form parameters, when the body is `application/x-www-form-urlencoded`. */
  params?: URLSearchParams;
  /** Raw body, when the body is JSON (covered by `bodySHA256` in the query). */
  jsonBody?: string;
}

/**
 * The URL to verify against: our configured base, plus the path and query
 * exactly as fetched. nginx passes both through unmodified.
 *
 * Embedded credentials are stripped because Twilio drops them from the URL it
 * signs [T15]; a base URL carrying them is pathological anyway. The **port is
 * deliberately left alone** — normalising it here would defeat the SDK's
 * with-port/without-port attempts.
 */
export function signedUrl(baseUrl: string, path: string, query: string, hasQuery = false): string {
  const u = new URL(baseUrl);
  u.username = "";
  u.password = "";
  // OB-6 / 9L A4: BASE_URL is an origin, not a second path prefix.
  if (u.pathname !== "/" || u.search || u.hash || !["http:", "https:"].includes(u.protocol)) {
    throw new Error("Twilio BASE_URL must be an HTTP(S) origin");
  }
  const base = `${u.protocol}//${u.host}`;
  return `${base}${path}${query || hasQuery ? `?${query}` : ""}`;
}

/**
 * `URLSearchParams` → the shape Twilio's signer expects.
 *
 * A name that appears once is a string; a name that repeats is an array, which
 * is what triggers the vendor's dedupe-sort-and-repeat-the-name branch. Passing
 * a flattened object instead would reintroduce exactly the ambiguity above.
 */
export function paramsToObject(params: URLSearchParams): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = Object.create(null);
  for (const [name, value] of params) {
    const seen = out[name];
    if (seen === undefined) out[name] = value;
    else if (Array.isArray(seen)) seen.push(value);
    else out[name] = [seen, value];
  }
  return out;
}

export function verifyTwilioSignature(input: SignatureInput): SignatureResult {
  if (!input.signature) return { valid: false, reason: "no_signature" };
  if (!input.authTokens.current) return { valid: false, reason: "no_credentials" };

  const urls = [input.baseUrl, ...(input.sharedBaseUrl ? [input.sharedBaseUrl] : [])].map((base) => signedUrl(base, input.path, input.query, input.hasQuery));
  // A JSON body is not in the signed string at all: Twilio puts a `bodySHA256`
  // in the query, signs the URL, and the body is covered only by that hash.
  const signedParams = input.jsonBody !== undefined ? {} : paramsToObject(input.params ?? new URLSearchParams());

  const candidates: Array<["current" | "previous", string]> = [["current", input.authTokens.current]];
  if (input.authTokens.previous) candidates.push(["previous", input.authTokens.previous]);

  let matched: "current" | "previous" | null = null;
  for (const [keyUsed, token] of candidates) {
    for (const url of urls) {
      if (validateRequest(token, input.signature, url, signedParams)) {
        matched = keyUsed;
        break;
      }
    }
    if (matched) break;
  }
  if (!matched) return { valid: false, reason: "bad_signature" };

  // Checked only after the signature, so an unauthenticated caller learns
  // nothing from the distinction between a missing and a mismatched hash.
  if (input.jsonBody !== undefined) {
    const expected = new URLSearchParams(input.query).get("bodySHA256");
    if (!expected) return { valid: false, reason: "body_hash_missing" };
    if (!validateBody(input.jsonBody, expected)) return { valid: false, reason: "body_hash_mismatch" };
  }

  return { valid: true, keyUsed: matched };
}

/** Exposed for tests that need to assert on the hash Twilio would compute. */
export function bodyHash(body: string): string {
  return createHash("sha256").update(Buffer.from(body, "utf8")).digest("hex");
}


export interface VerificationEvidence {
  result: SignatureResult;
  validator: string;
  mode: "form" | "bodySHA256";
  keyIds: Record<string, string>;
  configId: string;
}

/** 9L A7: identify the exact credential/config without persisting auth secrets. */
export function verificationEvidence(result: SignatureResult, url: string, mode: VerificationEvidence["mode"], authTokens?: { current: string; previous?: string }): VerificationEvidence {
  const keyIds = Object.fromEntries(Object.entries(authTokens ?? {}).map(([slot, token]) =>
    [slot, createHmac("sha256", token).update("cape/webhook-verifier/key-id/v1").digest("hex")]));
  const validator = `twilio-node@${twilioVersion}`;
  const configId = createHash("sha256").update(JSON.stringify({ url, mode, keyIds, validator })).digest("hex");
  return { result, validator, mode, keyIds, configId };
}
