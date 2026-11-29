import { createHash } from "node:crypto";
import { safeEqual } from "@/common/crypto";
import { isPublicIpv4 } from "./policy";

/**
 * The verification fetch — proving control of an IPv4 the way ACME's HTTP-01
 * proves control of a name (contract §3).
 *
 * **This is an SSRF surface, and every limit below is part of the guard.** The
 * address came from an unauthenticated caller and this process sits on a box
 * beside Postgres, the updater sidecar and every other product's loopback
 * port. So:
 *
 *  - the address is re-checked against the strict public-unicast rule HERE,
 *    before any request, not only at claim time — a row is data, and data
 *    changes;
 *  - the URL is built from the IPv4 literal: no hostname, so no DNS lookup to
 *    rebind, and no port, so port 80 and nothing else;
 *  - `redirect: "manual"`: a 3xx is a failure and never followed, or the box
 *    could send this fetch anywhere it likes;
 *  - one 5-second deadline over the connection, the headers AND the body,
 *    enforced here rather than trusted to the fetch implementation;
 *  - at most 1 KiB is read, then the stream is cancelled;
 *  - the outcome names what was seen — refused, timed out, a status, a
 *    different body — and never echoes the body, so the service cannot be
 *    used to read whatever answers on someone else's port 80.
 */

export const CHALLENGE_PATH_PREFIX = "/.well-known/foxden-hosted/";
export const CHALLENGE_TIMEOUT_MS = 5_000;
export const CHALLENGE_MAX_BYTES = 1024;

/** `generateToken()`: 32 bytes, base64url, 43 characters. Anything else never becomes a path. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type ChallengeFetch = (input: string, init: RequestInit) => Promise<Response>;

export type ChallengeOutcome =
  | { kind: "matched" }
  /** Refused before any request: the address is not public unicast, or the token is not one we mint. */
  | { kind: "unsafe_target" }
  /** The connection failed — refused, reset, unreachable. */
  | { kind: "refused" }
  | { kind: "timed_out" }
  /** Anything but 200, including every 3xx. */
  | { kind: "status"; status: number }
  /** A fetch implementation that followed a redirect despite `redirect: "manual"`. */
  | { kind: "redirected" }
  /** A different body, or more than 1 KiB of one. */
  | { kind: "wrong_body" };

export function challengePath(token: string): string {
  return `${CHALLENGE_PATH_PREFIX}${token}`;
}

/** SHA-256 hex of the body a responder must serve. Only this is stored. */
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

  // One trailing newline is what `echo` and most editors add; dropping it is
  // the only normalization. Compared as SHA-256 digests, in constant time.
  const trimmed = body.at(-1) === 0x0a ? body.subarray(0, -1) : body;
  return safeEqual(challengeBodySha256(trimmed), target.expectedBodySha256)
    ? { kind: "matched" }
    : { kind: "wrong_body" };
}

/**
 * At most `max` bytes, or why not. Each read races the deadline, so a
 * responder that sends headers and then trickles (or stalls) cannot hold the
 * request open past it, whatever the fetch implementation does with `signal`.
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

/** One sentence for the 422, naming what was seen and never the body. */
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
