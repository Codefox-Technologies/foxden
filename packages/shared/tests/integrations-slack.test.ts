import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  classifySlackError, lookupSlackUserByEmail, postSlackMessage, slackCall, slackMaybeDone, unfurlSlackLinks, updateSlackMessage,
} from "../src/integrations/slack.ts";
import { slackSignature, verifySlackSignature } from "../src/integrations/slack-signature.ts";

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify(body), { status, headers }));

describe("error taxonomy", () => {
  it.each([
    ["token_revoked", "token"], ["channel_not_found", "channel"], ["ratelimited", "retry"], ["whatever", "refused"],
  ])("%s is %s", (code, kind) => expect(classifySlackError(code).kind).toBe(kind));
});

describe("postSlackMessage", () => {
  it("posts as JSON with the token in the header only, never unfurling", async () => {
    const fetch = reply(200, { ok: true, ts: "1700000000.000100" });
    const out = await postSlackMessage({ token: "xoxb-secret", channel: "C1", message: { text: "hi" }, fetch });
    expect(out).toEqual({ kind: "ok", value: { ts: "1700000000.000100" } });
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://slack.com/api/chat.postMessage");
    expect(String(url)).not.toContain("xoxb");
    expect((init!.headers as Record<string, string>).authorization).toBe("Bearer xoxb-secret");
    expect(String(init!.body)).not.toContain("xoxb");
    expect(JSON.parse(String(init!.body))).toMatchObject({ channel: "C1", text: "hi", unfurl_links: false, unfurl_media: false });
    expect(init!.redirect).toBe("manual");
  });
  it("threads and broadcasts only together", async () => {
    const fetch = reply(200, { ok: true, ts: "1.1" });
    await postSlackMessage({ token: "t", channel: "C1", message: { text: "x" }, broadcast: true, fetch });
    expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body))).not.toHaveProperty("reply_broadcast");
    await postSlackMessage({ token: "t", channel: "C1", message: { text: "x" }, threadTs: "1.2", broadcast: true, fetch });
    expect(JSON.parse(String(fetch.mock.calls[1]![1]!.body))).toMatchObject({ thread_ts: "1.2", reply_broadcast: true });
  });
  it("sorts a 429 with Retry-After, a 5xx, and an ok:false answer", async () => {
    expect(await postSlackMessage({ token: "t", channel: "C", message: {}, fetch: reply(429, {}, { "retry-after": "7" }) })).toEqual({ kind: "rate_limited", retryAfterMs: 7000 });
    expect(await postSlackMessage({ token: "t", channel: "C", message: {}, fetch: reply(502, {}) })).toEqual({ kind: "retry", code: "http_502" });
    expect(await postSlackMessage({ token: "t", channel: "C", message: {}, fetch: reply(200, { ok: false, error: "not_in_channel" }) })).toEqual({ kind: "channel", code: "not_in_channel" });
  });
  it("never follows a redirect (the attack: a token sent to a host Slack did not name)", async () => {
    expect(await postSlackMessage({ token: "t", channel: "C", message: {}, fetch: reply(302, {}, { location: "https://evil.test" }) })).toEqual({ kind: "refused", code: "http_302" });
  });
  it("calls a timeout ambiguous and a refused connection a network failure", async () => {
    const timeout = vi.fn(async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); });
    const down = vi.fn(async () => { throw new TypeError("fetch failed https://slack.com?token=xoxb-leak"); });
    const a = await slackCall({ token: "t", method: "m", fetch: timeout }, () => true);
    const b = await slackCall({ token: "t", method: "m", fetch: down }, () => true);
    expect(a).toEqual({ kind: "retry", code: "ambiguous" });
    expect(b).toEqual({ kind: "retry", code: "network" });
    expect(JSON.stringify(b)).not.toContain("xoxb");
    expect(slackMaybeDone(a)).toBe(true);
    expect(slackMaybeDone(b)).toBe(false);
  });
  it("names the scope Slack says is missing", async () => {
    const out = await postSlackMessage({ token: "t", channel: "C", message: {}, fetch: reply(200, { ok: false, error: "missing_scope", needed: "chat:write" }) });
    expect(out).toEqual({ kind: "token", code: "missing_scope", needed: "chat:write" });
  });
});

describe("an ok answer without a ts", () => {
  it("is refused by default, so nobody stores a blank ts", async () => {
    const out = await postSlackMessage({ token: "t", channel: "C", message: { text: "x" }, fetch: reply(200, { ok: true }) });
    expect(out).toEqual({ kind: "refused", code: "invalid_response" });
  });
  it("is a landed post for a caller that only needs to know it went out (retrying would post it twice)", async () => {
    const out = await postSlackMessage({ token: "t", channel: "C", message: { text: "x" }, tsOptional: true, fetch: reply(200, { ok: true }) });
    expect(out).toEqual({ kind: "ok", value: { ts: "" } });
  });
});

describe("updateSlackMessage", () => {
  it("sends chat.update", async () => {
    const fetch = reply(200, { ok: true, ts: "1.5" });
    expect((await updateSlackMessage({ token: "t", channel: "C", ts: "1.5", message: { text: "x" }, fetch })).kind).toBe("ok");
    expect(String(fetch.mock.calls[0]![0])).toContain("chat.update");
  });
});

describe("unfurlSlackLinks", () => {
  const unfurls = { "https://library.example/p/pge_1": { blocks: [{ type: "section", text: { type: "mrkdwn", text: "*Rota*" } }] } };

  it("sends chat.unfurl form-encoded, the cards as a JSON string, the token in the header only", async () => {
    const fetch = reply(200, { ok: true });
    expect(await unfurlSlackLinks({ token: "xoxb-secret", channel: "C1", ts: "1700000000.000100", unfurls, fetch })).toEqual({ kind: "ok", value: true });
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://slack.com/api/chat.unfurl");
    expect((init!.headers as Record<string, string>).authorization).toBe("Bearer xoxb-secret");
    expect((init!.headers as Record<string, string>)["content-type"]).toBe("application/x-www-form-urlencoded");
    const body = new URLSearchParams(String(init!.body));
    expect(String(init!.body)).not.toContain("xoxb");
    expect(body.get("channel")).toBe("C1");
    expect(body.get("ts")).toBe("1700000000.000100");
    expect(body.has("unfurl_id")).toBe(false);
    expect(JSON.parse(body.get("unfurls")!)).toEqual(unfurls);
    expect(init!.redirect).toBe("manual");
  });
  it("answers a link still in the composer by its unfurl id and source", async () => {
    const fetch = reply(200, { ok: true });
    await unfurlSlackLinks({ token: "t", unfurlId: "C123.456.abc", source: "composer", unfurls, fetch });
    const body = new URLSearchParams(String(fetch.mock.calls[0]![1]!.body));
    expect(body.get("unfurl_id")).toBe("C123.456.abc");
    expect(body.get("source")).toBe("composer");
    expect(body.has("channel")).toBe(false);
  });
  it("sorts Slack's refusals like every other call", async () => {
    expect(await unfurlSlackLinks({ token: "t", channel: "C", ts: "1.1", unfurls, fetch: reply(200, { ok: false, error: "missing_scope", needed: "links:write" }) })).toEqual({ kind: "token", code: "missing_scope", needed: "links:write" });
    expect(await unfurlSlackLinks({ token: "t", channel: "C", ts: "1.1", unfurls, fetch: reply(200, { ok: false, error: "cannot_unfurl_url" }) })).toEqual({ kind: "refused", code: "cannot_unfurl_url" });
    expect(await unfurlSlackLinks({ token: "t", channel: "C", ts: "1.1", unfurls, fetch: reply(429, {}, { "retry-after": "3" }) })).toEqual({ kind: "rate_limited", retryAfterMs: 3000 });
  });
});

describe("verifySlackSignature", () => {
  const secret = "signing-0123456789abcdef";
  const body = '{"type":"event_callback","event_id":"Ev1"}';
  const now = 1_700_000_000;
  const ts = String(now);
  const signed = slackSignature(secret, ts, body);

  it("signs `v0:<timestamp>:<body>` with HMAC-SHA256, as Slack does", () => {
    expect(signed).toBe(`v0=${createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex")}`);
  });
  it("accepts a good signature inside the window", () => {
    expect(verifySlackSignature({ signingSecret: secret, timestamp: ts, signature: signed, rawBody: body, nowSeconds: now + 30 })).toBe("ok");
  });
  it("refuses a body changed after signing, and another app's secret (the attack: a forged event)", () => {
    expect(verifySlackSignature({ signingSecret: secret, timestamp: ts, signature: signed, rawBody: body.replace("Ev1", "Ev2"), nowSeconds: now })).toBe("bad_signature");
    expect(verifySlackSignature({ signingSecret: "another-0123456789abcdef", timestamp: ts, signature: signed, rawBody: body, nowSeconds: now })).toBe("bad_signature");
    expect(verifySlackSignature({ signingSecret: secret, timestamp: ts, signature: "v0=nothex", rawBody: body, nowSeconds: now })).toBe("bad_signature");
  });
  it("refuses a captured request replayed after the window (the attack: a replay)", () => {
    expect(verifySlackSignature({ signingSecret: secret, timestamp: ts, signature: signed, rawBody: body, nowSeconds: now + 301 })).toBe("stale");
    expect(verifySlackSignature({ signingSecret: secret, timestamp: ts, signature: signed, rawBody: body, nowSeconds: now - 301 })).toBe("stale");
  });
  it("refuses a timestamp moved into the window, since the timestamp is signed", () => {
    expect(verifySlackSignature({ signingSecret: secret, timestamp: String(now + 600), signature: signed, rawBody: body, nowSeconds: now + 600 })).toBe("bad_signature");
  });
  it("calls a request with no signature or no timestamp missing", () => {
    expect(verifySlackSignature({ signingSecret: secret, timestamp: null, signature: signed, rawBody: body, nowSeconds: now })).toBe("missing");
    expect(verifySlackSignature({ signingSecret: secret, timestamp: ts, signature: null, rawBody: body, nowSeconds: now })).toBe("missing");
  });
});

describe("lookupSlackUserByEmail", () => {
  it("is form-encoded (JSON is refused by Slack)", async () => {
    const fetch = reply(200, { ok: true, user: { id: "U1" } });
    expect(await lookupSlackUserByEmail({ token: "t", email: "a@b.co", fetch })).toEqual({ kind: "ok", value: "U1" });
    const init = fetch.mock.calls[0]![1]!;
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(String(init.body)).toBe("email=a%40b.co");
  });
  it("reads users_not_found as 'nobody', not as a failure", async () => {
    expect(await lookupSlackUserByEmail({ token: "t", email: "a@b.co", fetch: reply(200, { ok: false, error: "users_not_found" }) })).toEqual({ kind: "ok", value: null });
  });
});
