/**
 * Who may ask the control service anything: a request signed with the control key.
 *
 *   X-Foxden-Time       unix seconds
 *   X-Foxden-Nonce      at least 16 random bytes, hex
 *   X-Foxden-Signature  lowercase hex of HMAC-SHA256 over
 *                       METHOD "\n" PATH "\n" TIME "\n" NONCE "\n" SHA256HEX(body)
 *
 * The key is the control key's characters as written in its file (64 hex characters, read as text, never decoded).
 * A request is refused when its time is more than a minute off, its nonce was seen in the last two minutes, or its
 * signature differs. Every refusal is the same answer: the caller is not told which.
 *
 * Pure but for the nonce memory, which the caller owns (`NonceMemory`), so a test drives the clock.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { MAX_SKEW_SECONDS, NONCE_TTL_SECONDS, type ControlRequest } from "./contract.ts";

const NONCE_SHAPE = /^[0-9a-f]{32,128}$/;
const SIGNATURE_SHAPE = /^[0-9a-f]{64}$/;
const TIME_SHAPE = /^[0-9]{1,12}$/;

/** The string a signature covers. */
export function signingString(method: string, path: string, time: string, nonce: string, body: string): string {
  return [method.toUpperCase(), path, time, nonce, createHash("sha256").update(body).digest("hex")].join("\n");
}

/** The signature for a request: what Admin's client computes, and what a test signs with. */
export function sign(key: string, method: string, path: string, time: string, nonce: string, body: string): string {
  return createHmac("sha256", key).update(signingString(method, path, time, nonce, body)).digest("hex");
}

/** The nonces seen lately, each with the second it stops mattering. */
export class NonceMemory {
  private readonly seen = new Map<string, number>();

  has(nonce: string, nowSeconds: number): boolean {
    this.prune(nowSeconds);
    return this.seen.has(nonce);
  }

  remember(nonce: string, nowSeconds: number): void {
    this.seen.set(nonce, nowSeconds + NONCE_TTL_SECONDS);
  }

  get size(): number {
    return this.seen.size;
  }

  private prune(nowSeconds: number): void {
    for (const [nonce, until] of this.seen) if (until <= nowSeconds) this.seen.delete(nonce);
  }
}

export type AuthRefusal = "headers" | "time" | "replay" | "signature";

/**
 * Null when the request is the key holder's, else why not (for the host's log only: the answer on the wire is the
 * same for all four). A nonce is remembered only once its signature holds, so a stranger cannot fill the memory.
 */
export function verifyRequest(key: string, req: ControlRequest, nonces: NonceMemory, nowMs: number): AuthRefusal | null {
  const time = req.headers["x-foxden-time"] ?? "";
  const nonce = req.headers["x-foxden-nonce"] ?? "";
  const signature = req.headers["x-foxden-signature"] ?? "";
  if (!TIME_SHAPE.test(time) || !NONCE_SHAPE.test(nonce) || !SIGNATURE_SHAPE.test(signature)) return "headers";
  const nowSeconds = Math.floor(nowMs / 1000);
  if (Math.abs(nowSeconds - Number(time)) > MAX_SKEW_SECONDS) return "time";
  const expected = Buffer.from(sign(key, req.method, req.path, time, nonce, req.body), "utf8");
  const given = Buffer.from(signature, "utf8");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return "signature";
  if (nonces.has(nonce, nowSeconds)) return "replay";
  nonces.remember(nonce, nowSeconds);
  return null;
}
