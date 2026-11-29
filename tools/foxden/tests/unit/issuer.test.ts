/**
 * The device-login issuer's word is not taken literally on the one field
 * that paces a loop: `interval: 0` used to be honoured, and `foxden login`
 * polled the token route as fast as the network answered.
 */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { MAX_POLL_INTERVAL_S, MIN_POLL_INTERVAL_S, pollForToken, requestDeviceCode } from "../../src/adapters/issuer.ts";

const ISSUER = "https://admin.test";

function issuerSaying(interval: unknown): typeof fetch {
  return (async () =>
    new Response(
      JSON.stringify({
        device_code: "dev",
        user_code: "BCDF-GHJK",
        verification_uri: `${ISSUER}/device`,
        expires_in: 600,
        ...(interval === undefined ? {} : { interval }),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as unknown as typeof fetch;
}

describe("device-code poll interval is clamped", () => {
  test("0 and a negative become the 1 s floor — never a tight loop", async () => {
    expect((await requestDeviceCode(issuerSaying(0), ISSUER)).intervalSeconds).toBe(MIN_POLL_INTERVAL_S);
    expect((await requestDeviceCode(issuerSaying(-30), ISSUER)).intervalSeconds).toBe(1);
  });

  test("an hour becomes the 60 s ceiling — a code that expires in ten minutes is still polled", async () => {
    expect((await requestDeviceCode(issuerSaying(3600), ISSUER)).intervalSeconds).toBe(MAX_POLL_INTERVAL_S);
    expect((await requestDeviceCode(issuerSaying(60), ISSUER)).intervalSeconds).toBe(60);
  });

  test("a sane value passes through, and a missing one is RFC 8628's 5 s default", async () => {
    expect((await requestDeviceCode(issuerSaying(5), ISSUER)).intervalSeconds).toBe(5);
    expect((await requestDeviceCode(issuerSaying(undefined), ISSUER)).intervalSeconds).toBe(5);
    expect((await requestDeviceCode(issuerSaying("fast"), ISSUER)).intervalSeconds).toBe(5);
  });
});

describe("a dropped poll is transient, a refusal is not", () => {
  const answering = (status: number, body: unknown = {}) =>
    (async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;

  test("an unreachable issuer and any 5xx come back as transient, never thrown", async () => {
    const offline = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect((await pollForToken(offline, ISSUER, "dev")).kind).toBe("transient");
    for (const status of [500, 502, 503, 504]) {
      expect((await pollForToken(answering(status), ISSUER, "dev")).kind).toBe("transient");
    }
  });

  test("RFC 8628's refusals and an unknown 4xx keep their meaning", async () => {
    expect((await pollForToken(answering(400, { error: "access_denied" }), ISSUER, "dev")).kind).toBe("denied");
    expect((await pollForToken(answering(400, { error: "expired_token" }), ISSUER, "dev")).kind).toBe("expired");
    expect((await pollForToken(answering(401), ISSUER, "dev")).kind).toBe("error");
  });
});
