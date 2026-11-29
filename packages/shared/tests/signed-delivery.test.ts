import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { SIGNATURE_HEADER, signBody, signedBodyPayload } from "../src/contracts/hmac.ts";
import { signEventDelivery } from "../src/contracts/suite-events.ts";
import { judgeStatus, signedHeaders } from "../src/net/signature-profile.ts";

/**
 * The three signers (Corsac's webhooks, Pampas' destinations, Admin's event router) now share one header builder.
 * Every existing subscriber verifies these exact bytes, so each format is pinned here against the HMAC written out by
 * hand, the way each product did it before.
 */
const BODY = '{"hello":"world"}';
const SECRET = "whsec_test";
const NOW = new Date("2026-11-05T10:00:00Z");
const TS = Math.floor(NOW.getTime() / 1000).toString();
const hex = (payload: string) => createHmac("sha256", SECRET).update(payload).digest("hex");

describe("signedHeaders", () => {
  it("Corsac: sha256=<hex> over the raw body in x-corsac-signature, no timestamp, caller headers kept in order", () => {
    const headers = signedHeaders({
      body: BODY,
      secret: SECRET,
      profile: { kind: "body", header: "x-corsac-signature" },
      headers: { "content-type": "application/json", "x-corsac-event": "document.completed", "x-corsac-delivery": "dlv_1" },
    });
    expect(headers["x-corsac-signature"]).toBe(`sha256=${hex(BODY)}`);
    expect(Object.keys(headers)).toEqual(["content-type", "x-corsac-event", "x-corsac-delivery", "x-corsac-signature"]);
  });

  it("Pampas den: the same value under x-codefox-signature, still no timestamp", () => {
    const headers = signedHeaders({
      body: BODY,
      secret: SECRET,
      profile: { kind: "body", header: SIGNATURE_HEADER },
      headers: { "content-type": "application/json" },
    });
    expect(headers).toEqual({ "content-type": "application/json", [SIGNATURE_HEADER]: `sha256=${hex(BODY)}` });
    expect(headers[SIGNATURE_HEADER]).toBe(signBody(BODY, SECRET));
  });

  it("Pampas standard: the timestamp in seconds is sent and signed as `${ts}.${body}`", () => {
    const headers = signedHeaders({
      body: BODY,
      secret: SECRET,
      now: NOW,
      profile: { kind: "timestamped", header: SIGNATURE_HEADER, timestampHeader: "x-codefox-timestamp" },
      headers: { "content-type": "application/json" },
    });
    expect(headers["x-codefox-timestamp"]).toBe(TS);
    expect(headers[SIGNATURE_HEADER]).toBe(`sha256=${hex(signedBodyPayload(TS, BODY))}`);
  });

  it("Admin's event router: signEventDelivery keeps its header set and order", () => {
    const headers = signEventDelivery({ rawBody: BODY, secret: SECRET, event: { id: "evt_1", type: "fennec.lead.created" }, now: NOW });
    expect(Object.keys(headers)).toHaveLength(5);
    expect(headers["content-type"]).toBe("application/json");
    expect(Object.values(headers).slice(1, 3)).toEqual(["evt_1", "fennec.lead.created"]);
    expect(headers[SIGNATURE_HEADER]).toBe(`sha256=${hex(signedBodyPayload(TS, BODY))}`);
  });

  it("a body signed for one secret does not verify under another", () => {
    const a = signedHeaders({ body: BODY, secret: "a", profile: { kind: "body", header: "h" } });
    const b = signedHeaders({ body: BODY, secret: "b", profile: { kind: "body", header: "h" } });
    expect(a.h).not.toBe(b.h);
  });
});

describe("judgeStatus", () => {
  it.each([
    [200, { ok: true, gone: false, permanent: false }],
    [410, { ok: false, gone: true, permanent: true }],
    [404, { ok: false, gone: false, permanent: true }],
    [429, { ok: false, gone: false, permanent: false }],
    [500, { ok: false, gone: false, permanent: false }],
    [302, { ok: false, gone: false, permanent: false }],
  ])("%i", (status, verdict) => {
    expect(judgeStatus(status)).toEqual(verdict);
  });
});
