import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from "node:crypto";

/**
 * VAPID (RFC 8292) with node:crypto alone. Pushes are CONTENT-FREE: nothing passes through the browser
 * vendor's push service but "wake up". Keys are base64url: the 65-byte uncompressed P-256 point and its
 * 32-byte scalar (`node scripts/vapid-keys.mjs` makes a pair). Both set, or push is off.
 */
export interface VapidKeys { publicKey: string; privateKey: KeyObject; subject: string }

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** Checked by signing and verifying once. */
export function loadVapidKeys(raw: { publicKey: string; privateKey: string; subject: string }): VapidKeys {
  const pub = Buffer.from(raw.publicKey, "base64url");
  const d = Buffer.from(raw.privateKey, "base64url");
  if (pub.length !== 65 || pub[0] !== 4) throw new Error("PUSH_VAPID_PUBLIC_KEY must be a 65-byte uncompressed P-256 point, base64url.");
  if (d.length !== 32) throw new Error("PUSH_VAPID_PRIVATE_KEY must be a 32-byte P-256 private key, base64url.");
  const jwk = { kty: "EC", crv: "P-256", x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) };
  const privateKey = createPrivateKey({ key: { ...jwk, d: b64u(d) }, format: "jwk" });
  const publicKey = createPublicKey({ key: jwk, format: "jwk" });
  const probe = Buffer.from("sechura-vapid-check");
  const sig = sign("sha256", probe, { key: privateKey, dsaEncoding: "ieee-p1363" });
  if (!verify("sha256", probe, { key: publicKey, dsaEncoding: "ieee-p1363" }, sig)) {
    throw new Error("PUSH_VAPID_PRIVATE_KEY doesn't belong to PUSH_VAPID_PUBLIC_KEY.");
  }
  if (!/^(mailto:|https:)/.test(raw.subject)) throw new Error("PUSH_VAPID_SUBJECT must be a mailto: or https: address.");
  return { publicKey: raw.publicKey, privateKey, subject: raw.subject };
}

/** `aud` is the push service's origin. Valid for 12 hours (the most is 24). */
export function vapidJwt(keys: VapidKeys, audience: string, now = new Date()): string {
  const head = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const claims = b64u(JSON.stringify({ aud: audience, exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: keys.subject }));
  const sig = sign("sha256", Buffer.from(`${head}.${claims}`), { key: keys.privateKey, dsaEncoding: "ieee-p1363" });
  return `${head}.${claims}.${b64u(sig)}`;
}

/** No body, an hour to live. */
export function pushHeaders(keys: VapidKeys, endpoint: URL, now = new Date()): Record<string, string> {
  return {
    authorization: `vapid t=${vapidJwt(keys, endpoint.origin, now)}, k=${keys.publicKey}`,
    ttl: String(PUSH_TTL_S),
    urgency: "normal",
    "content-length": "0",
  };
}

/** What it wakes for is shown this long too. */
export const PUSH_TTL_S = 3600;
