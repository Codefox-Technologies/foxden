import { createHash } from "node:crypto";
import { safeEqual } from "@/common/crypto";
import { isPublicIpv4 } from "./policy";

/**
 * Proves control of an IPv4, as ACME's HTTP-01 does. **This is an SSRF surface**: the address came from an
 * unauthenticated caller and this process sits beside Postgres and the other products' ports. Every limit is
 * part of the guard:
 * - the address is checked again HERE against the public-unicast rule, not only at claim time;
 * - the URL is built from the IPv4 literal: no DNS to rebind, no port but 80;
 * - `redirect: "manual"`: a 3xx is a failure, never followed;
 * - one 5-second deadline over the connection, headers AND body, enforced here;
 * - at most 1 KiB is read;
 * - the outcome says what was seen and never echoes the body.
 */

const CHALLENGE_PATH_PREFIX = "/.well-known/foxden-hosted/";
const CHALLENGE_TIMEOUT_MS = 5_000;
export const CHALLENGE_MAX_BYTES = 1024;

/** `generateToken()`'s shape. Anything else never becomes a path. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type ChallengeFetch = (input: string, init: RequestInit) => Promise<Response>;

export type ChallengeOutcome =
  | { kind: "matched" }
  /** Refused before any request: the address is not public unicast, or the token is not one we mint. */
  | { kind: "unsafe_target" }
  | { kind: "refused" }
  | { kind: "timed_out" }
  /** Including every 3xx. */
  | { kind: "status"; status: number }
  | { kind: "redirected" }
  /** A different body, or more than 1 KiB of one. */
  | { kind: "wrong_body" };

export function challengePath(token: string): string {
  return `${CHALLENGE_PATH_PREFIX}${token}`;
}

/** Only this is stored. */
export function challengeBodySha256(body: string | Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

export async function checkChallenge(
  fetchImpl: ChallengeFetch,
  target: { ipv4: string; token: string; expectedBodySha256: string },
  options: { timeoutMs?: number } = {},
): Promise<ChallengeOutcome> {
  if (!isPublicIpv4(target.ipv4) || !TOKEN_PATTERN.test(target.token)) return { kind: "unsafe_target" };

  const signal = AbortSignal.timeout(options.timeoutMs ?? CHALLENGE_TIMEOUT_MS);
  const deadline = new Promise<"timed_out">((resolve) => {
    if (signal.aborted) resolve("timed_out");
    else signal.addEventListener("abort", () => resolve("timed_out"), { once: true });
  });

  let response: Response;
  try {
    const answer = await Promise.race([
      fetchImpl(`http://${target.ipv4}${challengePath(target.token)}`, {
        method: "GET",
        redirect: "manual",
        signal,
        headers: { accept: "text/plain", "user-agent": "codefox-auth/hosted-names" },
      }),
      deadline,
    ]);
    if (answer === "timed_out") return { kind: "timed_out" };
    response = answer;
  } catch {
    return signal.aborted ? { kind: "timed_out" } : { kind: "refused" };
  }

  if (response.redirected) {
    await response.body?.cancel().catch(() => {});
    return { kind: "redirected" };
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    return { kind: "status", status: response.status };
  }

  const body = await readCapped(response.body, CHALLENGE_MAX_BYTES, deadline);
  if (body === "timed_out") return { kind: "timed_out" };
  if (body === "too_large" || body === "error") return { kind: "wrong_body" };

  // One trailing newline is what `echo` adds; dropping it is the only normalization. Digests are compared in
  // constant time.
  const trimmed = body.at(-1) === 0x0a ? body.subarray(0, -1) : body;
  return safeEqual(challengeBodySha256(trimmed), target.expectedBodySha256)
    ? { kind: "matched" }
    : { kind: "wrong_body" };
}

/**
 * Each read races the deadline, so a responder that trickles or stalls cannot hold the request open, whatever
 * the fetch does with `signal`.
 */
async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  max: number,
  deadline: Promise<"timed_out">,
): Promise<Uint8Array | "too_large" | "timed_out" | "error"> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), deadline]);
      if (next === "timed_out") return "timed_out";
      if (next.done) break;
      total += next.value.byteLength;
      if (total > max) return "too_large";
      chunks.push(next.value);
    }
  } catch {
    return "error";
  } finally {
    reader.cancel().catch(() => {});
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Never the body. */
export function describeOutcome(outcome: Exclude<ChallengeOutcome, { kind: "matched" }>, ipv4: string): string {
  switch (outcome.kind) {
    case "unsafe_target":
      return `${ipv4} is not a public IPv4 address, so it was not fetched.`;
    case "refused":
      return `The connection to ${ipv4} on port 80 failed; is the responder running and port 80 open?`;
    case "timed_out":
      return `${ipv4} did not answer on port 80 within ${CHALLENGE_TIMEOUT_MS / 1000} seconds.`;
    case "status":
      return `${ipv4} answered the challenge with HTTP ${outcome.status}, not 200 (redirects are never followed).`;
    case "redirected":
      return `${ipv4} redirected the challenge, and redirects are never followed.`;
    case "wrong_body":
      return `${ipv4} answered the challenge with a different body.`;
  }
}
