/**
 * How one suite app signs a call to another's door, and how the door checks it. The signature covers the time, the path
 * and the exact body: `${timestamp}.${path}.${body}`, so what is signed for one address opens no other.
 */
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "./signed-request.ts";
import { SIGNATURE_HEADER, signBody, signedBodyPayload, verifySignature } from "./hmac.ts";

type Now = () => Date;
const clock: Now = () => new Date();

/** The headers for one request of exactly `body` to the door at `path`. */
export function signPairRequest(path: string, body: string, secret: string, now: Now = clock): Record<string, string> {
  const timestamp = Math.floor(now().getTime() / 1000).toString();
  return {
    "content-type": "application/json",
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: signBody(signedBodyPayload(timestamp, `${path}.${body}`), secret),
  };
}

export type VerifyDoorResult = { ok: true } | { ok: false; code: "bad_timestamp" | "stale_request" | "bad_signature" };

export interface VerifyDoorInput {
  /** The door's OWN path, never one the request names. */
  path: string;
  /** The RAW body, before it is parsed. */
  rawBody: string;
  headers: { get(name: string): string | null };
  secret: string;
  now?: Now;
}

/** Never throws. */
export function verifyPairRequest({ path, rawBody, headers, secret, now = clock }: VerifyDoorInput): VerifyDoorResult {
  const timestamp = headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) return { ok: false, code: "bad_timestamp" };
  const skew = Math.abs(Math.floor(now().getTime() / 1000) - Number(timestamp));
  if (!Number.isFinite(skew) || skew > DEFAULT_MAX_SKEW_SECONDS) return { ok: false, code: "stale_request" };
  return verifySignature(signedBodyPayload(timestamp, `${path}.${rawBody}`), secret, headers.get(SIGNATURE_HEADER))
    ? { ok: true }
    : { ok: false, code: "bad_signature" };
}
