import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { readWhatsAppPayload, whatsAppDedupeKey } from "@/lib/whatsapp/payload";
import { verifyWhatsAppSignature, whatsAppVerification } from "@/lib/whatsapp/signature";
import { WHATSAPP_WINDOW_MARGIN_MS, WHATSAPP_WINDOW_MS, whatsAppWindow } from "@/lib/whatsapp/window";

/**
 * WhatsApp's three pure pieces: whether a payload really came from Meta, what it says, and whether Meta will accept
 * a reply at all.
 *
 * The signature cases are the ones that matter most. This webhook is reachable with no session and no same-origin
 * check, and it writes into customer conversations — so a forged body that got through would let anybody put words
 * in a customer's mouth and trigger the agent on them.
 */

const APP_SECRET = "an-app-secret-from-meta";
const PHONE_ID = "15550001111";
const sign = (body: string, secret = APP_SECRET) => `sha256=${createHmac("sha256", secret).update(Buffer.from(body)).digest("hex")}`;

describe("verifyWhatsAppSignature", () => {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });

  it("accepts a body signed with the app secret", () => {
    expect(verifyWhatsAppSignature({ appSecret: APP_SECRET, signature: sign(body), rawBody: Buffer.from(body) })).toBe("ok");
  });

  it("refuses a body signed with a different secret", () => {
    expect(verifyWhatsAppSignature({ appSecret: APP_SECRET, signature: sign(body, "someone-elses-secret"), rawBody: Buffer.from(body) })).toBe("bad_signature");
  });

  it("refuses a tampered body under a genuine signature", () => {
    const signature = sign(body);
    const tampered = Buffer.from(body.replace("[]", '[{"id":"1"}]'));
    expect(verifyWhatsAppSignature({ appSecret: APP_SECRET, signature, rawBody: tampered })).toBe("bad_signature");
  });

  it("is computed over the bytes as received, not over re-serialised JSON", () => {
    // Meta's spacing is its own; re-serialising would change the digest and refuse every genuine request.
    const spaced = '{ "object" : "whatsapp_business_account" , "entry" : [] }';
    expect(verifyWhatsAppSignature({ appSecret: APP_SECRET, signature: sign(spaced), rawBody: Buffer.from(spaced) })).toBe("ok");
  });
});

describe("whatsAppVerification", () => {
  const params = (init: Record<string, string>) => new URLSearchParams(init);

  it("echoes the challenge when the mode and token are right", () => {
    expect(whatsAppVerification(params({ "hub.mode": "subscribe", "hub.verify_token": "tok", "hub.challenge": "abc123" }), "tok"))
      .toEqual({ ok: true, challenge: "abc123" });
  });

  it("refuses the wrong token, and a token that is merely a prefix of the right one", () => {
    expect(whatsAppVerification(params({ "hub.mode": "subscribe", "hub.verify_token": "nope", "hub.challenge": "abc" }), "tok"))
      .toEqual({ ok: false, reason: "token" });
    expect(whatsAppVerification(params({ "hub.mode": "subscribe", "hub.verify_token": "to", "hub.challenge": "abc" }), "tok"))
      .toEqual({ ok: false, reason: "token" });
  });

  it("refuses another mode, and a challenge it would not echo safely", () => {
    expect(whatsAppVerification(params({ "hub.mode": "unsubscribe", "hub.verify_token": "tok", "hub.challenge": "abc" }), "tok"))
      .toEqual({ ok: false, reason: "mode" });
    expect(whatsAppVerification(params({ "hub.mode": "subscribe", "hub.verify_token": "tok", "hub.challenge": "<script>" }), "tok"))
      .toEqual({ ok: false, reason: "challenge" });
  });
});

describe("whatsAppWindow", () => {
  const now = Date.parse("2026-10-27T12:00:00.000Z");

  it("is closed once 24 hours have passed", () => {
    const window = whatsAppWindow(new Date(now - WHATSAPP_WINDOW_MS - 1_000), now);
    expect(window).toMatchObject({ open: false, reason: "expired" });
  });

  it("closes early by the margin, so a reply is not queued for Meta to refuse later", () => {
    const justInside = whatsAppWindow(new Date(now - WHATSAPP_WINDOW_MS + WHATSAPP_WINDOW_MARGIN_MS + 1_000), now);
    const insideTheMargin = whatsAppWindow(new Date(now - WHATSAPP_WINDOW_MS + WHATSAPP_WINDOW_MARGIN_MS - 1_000), now);
    expect(justInside.open).toBe(true);
    expect(insideTheMargin).toMatchObject({ open: false, reason: "expired" });
  });

  it("treats an unparseable stamp as no window rather than an open one", () => {
    expect(whatsAppWindow("not-a-date", now)).toMatchObject({ open: false, reason: "never_wrote" });
  });
});

describe("readWhatsAppPayload", () => {
  const payload = (value: Record<string, unknown>) => ({
    object: "whatsapp_business_account",
    entry: [{ id: "1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: PHONE_ID, display_phone_number: "15550001111" }, ...value } }] }],
  });

  it("reads a text message with the sender's profile name", () => {
    const events = readWhatsAppPayload(payload({
      contacts: [{ wa_id: "447700900123", profile: { name: "Sam Lee" } }],
      messages: [{ id: "wamid.AAA", from: "447700900123", timestamp: "1761567420", type: "text", text: { body: "Is SSO included?" } }],
    }));
    expect(events).toEqual([{
      kind: "message",
      message: { wamid: "wamid.AAA", from: "447700900123", phoneNumberId: PHONE_ID, timestamp: 1761567420, profileName: "Sam Lee", text: "Is SSO included?", type: "text" },
    }]);
  });

  it("ignores a payload that is not a WhatsApp account event", () => {
    expect(readWhatsAppPayload({ object: "page", entry: [] })).toEqual([]);
    expect(readWhatsAppPayload({})).toEqual([]);
    expect(readWhatsAppPayload(null)).toEqual([]);
    expect(readWhatsAppPayload("nonsense")).toEqual([]);
  });

  it("drops an unreadable row without discarding the readable ones beside it", () => {
    // A new Meta field must not make a genuine message unreadable; a refusal would only make Meta retry.
    const events = readWhatsAppPayload(payload({
      messages: [
        { id: "no-wamid-shape!!", from: "447700900123", timestamp: "1761567420", type: "text", text: { body: "dropped" } },
        { id: "wamid.OK", from: "447700900123", timestamp: "1761567421", type: "text", text: { body: "kept" }, some_new_field: { a: 1 } },
      ],
    }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ message: { text: "kept" } });
  });

  it("drops a message whose timestamp is outside any plausible range", () => {
    expect(readWhatsAppPayload(payload({ messages: [{ id: "wamid.OLD", from: "447700900123", timestamp: "1", type: "text", text: { body: "x" } }] }))).toEqual([]);
  });

  it("keys a message by its wamid and a status by wamid and state, so a retry is free", () => {
    expect(whatsAppDedupeKey({ kind: "message", message: { wamid: "wamid.A", from: "1", phoneNumberId: PHONE_ID, timestamp: 1, profileName: null, text: "x", type: "text" } })).toBe("wamid.A");
    expect(whatsAppDedupeKey({ kind: "status", status: { wamid: "wamid.A", state: "read", timestamp: 1, errorCode: null } })).toBe("status:wamid.A:read");
  });
});
