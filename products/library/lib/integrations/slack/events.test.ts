import { slackSignature } from "@codefox/shared/integrations/slack-signature";
import { describe, expect, it, vi } from "vitest";
import { receiveSlackEvent } from "./events";
import type { UnfurlJob } from "./unfurl";

const BASE = "https://library.example.com";
const config = { token: "xoxb-test", signingSecret: "signing-0123456789abcdef", baseUrl: BASE };
const now = new Date("2026-11-25T12:00:00Z");
const nowTs = String(Math.floor(now.getTime() / 1000));

function signed(body: unknown, opts: { ts?: string; secret?: string } = {}) {
  const rawBody = typeof body === "string" ? body : JSON.stringify(body);
  const timestamp = opts.ts ?? nowTs;
  return { rawBody, timestamp, signature: slackSignature(opts.secret ?? config.signingSecret, timestamp, rawBody) };
}

const linkShared = (links: string[], over: Record<string, unknown> = {}) => ({
  type: "event_callback",
  team_id: "T1",
  event_id: "Ev0123ABC",
  event: { type: "link_shared", channel: "C123", message_ts: "1700000000.000100", user: "U1", unfurl_id: "C123.1700000000.000100.abc", source: "conversations_history", links: links.map((url) => ({ url, domain: "library.example.com" })), ...over },
});

function deps() {
  const enqueue = vi.fn(async (_job: UnfurlJob, _key: string) => "job_1");
  return { enqueue, deps: { config, enqueue, now } };
}

describe("the Slack event route", () => {
  it("is not there while the feature is off", async () => {
    const { enqueue } = deps();
    expect(await receiveSlackEvent(signed(linkShared([`${BASE}/p/pge_1`])), { config: null, enqueue, now })).toEqual({ status: 404, body: { error: "not_set_up" } });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("answers Slack's URL challenge once the signature holds", async () => {
    const d = deps();
    expect(await receiveSlackEvent(signed({ type: "url_verification", challenge: "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P" }), d.deps)).toEqual({ status: 200, body: { challenge: "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P" } });
  });

  it("refuses a forged request before reading it, the challenge included (the attack: anyone posting events)", async () => {
    const d = deps();
    const forged = signed({ type: "url_verification", challenge: "x" }, { secret: "other-0123456789abcdef" });
    expect(await receiveSlackEvent(forged, d.deps)).toEqual({ status: 401, body: { error: "bad_signature" } });
    const tampered = signed(linkShared([`${BASE}/p/pge_1`]));
    expect(await receiveSlackEvent({ ...tampered, rawBody: tampered.rawBody.replace("pge_1", "pge_2") }, d.deps)).toEqual({ status: 401, body: { error: "bad_signature" } });
    expect(await receiveSlackEvent({ ...tampered, signature: null }, d.deps)).toEqual({ status: 401, body: { error: "missing" } });
    expect(d.enqueue).not.toHaveBeenCalled();
  });

  it("refuses a captured request replayed after five minutes (the attack: a replay)", async () => {
    const d = deps();
    const old = signed(linkShared([`${BASE}/p/pge_1`]), { ts: String(Number(nowTs) - 301) });
    expect(await receiveSlackEvent(old, d.deps)).toEqual({ status: 401, body: { error: "stale" } });
    expect(d.enqueue).not.toHaveBeenCalled();
  });

  it("queues one job per event, keyed on its id, so Slack's retry or a replay inside the window adds nothing", async () => {
    const d = deps();
    const req = signed(linkShared([`${BASE}/p/pge_1`, "https://elsewhere.test/p/pge_9", `${BASE}/r/abcdefghijklmnopqrstuv`]));
    expect(await receiveSlackEvent(req, d.deps)).toEqual({ status: 200, body: { ok: true } });
    expect(await receiveSlackEvent(req, d.deps)).toEqual({ status: 200, body: { ok: true } });
    expect(d.enqueue).toHaveBeenCalledTimes(2);
    const [[job, key], [, again]] = d.enqueue.mock.calls as unknown as Array<[UnfurlJob, string]>;
    expect(key).toBe("slack-unfurl:Ev0123ABC");
    expect(again).toBe(key);
    expect(job).toEqual({
      eventId: "Ev0123ABC",
      channel: "C123",
      ts: "1700000000.000100",
      unfurlId: "C123.1700000000.000100.abc",
      source: "conversations_history",
      links: [{ url: `${BASE}/p/pge_1`, pageId: "pge_1" }],
      at: now.toISOString(),
    });
  });

  it("queues nothing for a message whose links are all elsewhere", async () => {
    const d = deps();
    expect(await receiveSlackEvent(signed(linkShared(["https://elsewhere.test/p/pge_1", `${BASE}/s/handbook`])), d.deps)).toEqual({ status: 200, body: { ok: true } });
    expect(d.enqueue).not.toHaveBeenCalled();
  });

  it("takes any other event and queues nothing", async () => {
    const d = deps();
    expect((await receiveSlackEvent(signed({ type: "event_callback", event_id: "Ev1", event: { type: "app_mention" } }), d.deps)).status).toBe(200);
    expect(d.enqueue).not.toHaveBeenCalled();
  });

  it("answers a signed body that is not JSON 400", async () => {
    expect((await receiveSlackEvent(signed("not json"), deps().deps)).status).toBe(400);
  });
});
