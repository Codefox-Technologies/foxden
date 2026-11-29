import { describe, expect, it, vi } from "vitest";
import {
  CHALLENGE_MAX_BYTES,
  challengeBodySha256,
  challengePath,
  checkChallenge,
  describeOutcome,
  type ChallengeFetch,
} from "./challenge";

/**
 * The verification fetch is the one place this service makes a request to an
 * address a stranger chose. Every test here names the attack it stops.
 */

const TOKEN = "A".repeat(21) + "_-" + "b".repeat(20); // 43 base64url characters
const BODY = "the-challenge-body-a-claimant-must-serve-ok";
const TARGET = { ipv4: "5.75.1.2", token: TOKEN, expectedBodySha256: challengeBodySha256(BODY) };

function respondWith(response: () => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl: ChallengeFetch = async (url, init) => {
    calls.push({ url, init });
    return response();
  };
  return { fetchImpl, calls };
}

/** A body that sends `first` and then never ends — a responder holding the connection open. */
function stalling(first: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(first));
    },
  });
}

describe("checkChallenge", () => {
  it("fetches http://<ipv4>/.well-known/foxden-hosted/<token> on port 80, never following redirects", async () => {
    const { fetchImpl, calls } = respondWith(() => new Response(BODY));
    expect(await checkChallenge(fetchImpl, TARGET)).toEqual({ kind: "matched" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`http://5.75.1.2${challengePath(TOKEN)}`);
    expect(new URL(calls[0]!.url).port).toBe("");
    expect(calls[0]!.init.redirect).toBe("manual");
    expect(calls[0]!.init.method).toBe("GET");
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("accepts the body with one trailing newline, and only one", async () => {
    expect(await checkChallenge(respondWith(() => new Response(`${BODY}\n`)).fetchImpl, TARGET)).toEqual({ kind: "matched" });
    expect(await checkChallenge(respondWith(() => new Response(`${BODY}\n\n`)).fetchImpl, TARGET)).toEqual({ kind: "wrong_body" });
    expect(await checkChallenge(respondWith(() => new Response(` ${BODY}`)).fetchImpl, TARGET)).toEqual({ kind: "wrong_body" });
  });

  it("refuses private, loopback, metadata and oddly spelled addresses before any request (attack: SSRF)", async () => {
    const fetchImpl = vi.fn<ChallengeFetch>();
    for (const ipv4 of [
      "127.0.0.1",
      "10.0.0.5",
      "172.17.0.1", // the Docker bridge
      "192.168.1.1",
      "169.254.169.254", // cloud metadata
      "100.100.100.200", // Alibaba's metadata, in CGNAT space
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "0177.0.0.1",
      "0x7f.0.0.1",
      "127.1",
      "2130706433",
      "localhost",
      "5.75.1.2:3020", // a port smuggled in with the address
      "5.75.1.2/admin",
      "5.75.1.2@127.0.0.1",
    ]) {
      expect(await checkChallenge(fetchImpl, { ...TARGET, ipv4 }), ipv4).toEqual({ kind: "unsafe_target" });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a token that is not one we mint before any request (attack: path injection from a tampered row)", async () => {
    const fetchImpl = vi.fn<ChallengeFetch>();
    for (const token of ["../../api/health", "a/b", `${TOKEN}?x=1`, `${TOKEN}#`, "short", ""]) {
      expect(await checkChallenge(fetchImpl, { ...TARGET, token }), token).toEqual({ kind: "unsafe_target" });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reports a 3xx as a status and does not follow it (attack: redirecting the fetch to an internal host)", async () => {
    const { fetchImpl, calls } = respondWith(
      () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1:3020/api/health" } }),
    );
    expect(await checkChallenge(fetchImpl, TARGET)).toEqual({ kind: "status", status: 302 });
    expect(calls).toHaveLength(1);
  });

  it("refuses a response a fetch implementation followed anyway", async () => {
    const followed = new Response(BODY);
    Object.defineProperty(followed, "redirected", { value: true });
    expect(await checkChallenge(respondWith(() => followed).fetchImpl, TARGET)).toEqual({ kind: "redirected" });
  });

  it("reports any other status without reading the body", async () => {
    expect(await checkChallenge(respondWith(() => new Response(BODY, { status: 404 })).fetchImpl, TARGET)).toEqual({
      kind: "status",
      status: 404,
    });
    expect(await checkChallenge(respondWith(() => new Response(null, { status: 204 })).fetchImpl, TARGET)).toEqual({
      kind: "status",
      status: 204,
    });
    expect(await checkChallenge(respondWith(() => new Response(BODY, { status: 500 })).fetchImpl, TARGET)).toEqual({
      kind: "status",
      status: 500,
    });
  });

  it("reads at most 1 KiB and calls a larger body wrong (attack: an oversize responder tying up memory)", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(512).fill(0x61));
      },
    });
    const outcome = await checkChallenge(respondWith(() => new Response(endless)).fetchImpl, TARGET);
    expect(outcome).toEqual({ kind: "wrong_body" });
    expect(pulled).toBeLessThanOrEqual(Math.ceil(CHALLENGE_MAX_BYTES / 512) + 2);
  });

  it("gives up on a responder that sends headers and then stalls (attack: slowloris on our worker)", async () => {
    const started = Date.now();
    const outcome = await checkChallenge(
      respondWith(() => new Response(stalling(BODY.slice(0, 5)))).fetchImpl,
      TARGET,
      { timeoutMs: 50 },
    );
    expect(outcome).toEqual({ kind: "timed_out" });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("gives up on a connection that never answers, whatever the fetch does with the signal", async () => {
    const hang: ChallengeFetch = () => new Promise<Response>(() => {});
    expect(await checkChallenge(hang, TARGET, { timeoutMs: 50 })).toEqual({ kind: "timed_out" });
  });

  it("reports a refused connection as refused", async () => {
    const refusing: ChallengeFetch = async () => {
      throw new TypeError("fetch failed");
    };
    expect(await checkChallenge(refusing, TARGET)).toEqual({ kind: "refused" });
  });

  it("calls a different body wrong, and the sentence never echoes it (attack: reading someone's port 80 through us)", async () => {
    const secretPage = "<html>internal admin panel, password=hunter2</html>";
    const outcome = await checkChallenge(respondWith(() => new Response(secretPage)).fetchImpl, TARGET);
    expect(outcome).toEqual({ kind: "wrong_body" });
    if (outcome.kind === "matched") throw new Error("unreachable");
    const sentence = describeOutcome(outcome, TARGET.ipv4);
    expect(sentence).not.toContain("hunter2");
    expect(sentence).not.toContain("html");
    expect(JSON.stringify(outcome)).not.toContain("hunter2");
  });

  it("names what was seen, one sentence each", () => {
    expect(describeOutcome({ kind: "refused" }, "5.75.1.2")).toMatch(/port 80/);
    expect(describeOutcome({ kind: "timed_out" }, "5.75.1.2")).toMatch(/5 seconds/);
    expect(describeOutcome({ kind: "status", status: 301 }, "5.75.1.2")).toMatch(/HTTP 301/);
    expect(describeOutcome({ kind: "wrong_body" }, "5.75.1.2")).toMatch(/different body/);
    expect(describeOutcome({ kind: "unsafe_target" }, "5.75.1.2")).toMatch(/not fetched/);
  });
});
