import { describe, expect, it, vi } from "vitest";
import { fallbackBinDocument } from "@/lib/driver/twilio/fallback-bin";
import { applyTwilioFallback, fallbackUrlProblem } from "./fallback";
import { capeWebhooks, pointTwilioNumber, readTwilioNumber, type TwilioNumber } from "./numbers";

// The module reads and writes instance_settings; nothing here reaches it.
vi.mock("@/lib/db/client", () => ({ db: {}, sql: {} }));

const BIN1 = "https://handler.twilio.com/twiml/EH" + "1".repeat(32);
const BIN2 = "https://handler.twilio.com/twiml/EH" + "2".repeat(32);
const want = { ...capeWebhooks("https://calls.example.com"), fallbackUrl: BIN2 };

describe("the pasted Bin URLs", () => {
  it("takes two TwiML Bin URLs that are not the same Bin", () => {
    expect(fallbackUrlProblem(BIN2, BIN1)).toBeNull();
    expect(fallbackUrlProblem(BIN2)).toBeNull();
  });

  it("refuses anything that is not a TwiML Bin URL, naming the field", () => {
    for (const url of ["", "http://handler.twilio.com/twiml/EH" + "2".repeat(32), "https://handler.twilio.com/twiml/EH123", "https://calls.example.com/api/voice/incoming",
      `${BIN2}?x=1`, "https://handler.twilio.com/twiml/AP" + "2".repeat(32)])
      expect(fallbackUrlProblem(url, BIN1)).toEqual({ code: "fallback_bin_url_invalid", field: "url" });
    expect(fallbackUrlProblem(BIN2, "https://example.com/bin")).toEqual({ code: "fallback_bin_url_invalid", field: "hangupBinUrl" });
  });

  it("refuses Bin 1 pasted as Bin 2: every caller in an outage would be hung up on", () => {
    expect(fallbackUrlProblem(BIN1, BIN1)).toEqual({ code: "fallback_bin_is_hangup_bin", field: "url" });
  });

  it("Bin 2 is built for the Bin 1 URL it was given", () => {
    expect(fallbackBinDocument({ baseUrl: "https://calls.example.com/", hangupBinUrl: BIN1 })).toContain(`action="${BIN1}"`);
  });
});

/** A Twilio account's numbers, held here: `update` writes what Twilio would store, unless told to drop the fallback. */
function fakeAccount(numbers: Array<Partial<TwilioNumber> & { sid: string; e164: string }>, opts: { dropFallback?: string } = {}) {
  const store = new Map(numbers.map(n => [n.sid, { sid: n.sid, phoneNumber: n.e164, friendlyName: "", voiceUrl: n.voiceUrl ?? "", voiceMethod: n.voiceMethod ?? "POST",
    statusCallback: n.statusCallback ?? "", statusCallbackMethod: n.statusCallbackMethod ?? "POST", voiceApplicationSid: "", trunkSid: "",
    voiceFallbackUrl: n.voiceFallbackUrl ?? "", voiceFallbackMethod: n.voiceFallbackMethod ?? "POST" }]));
  const updates: Array<{ sid: string; params: Record<string, string> }> = [];
  const incomingPhoneNumbers = Object.assign((sid: string) => ({
    fetch: async () => ({ ...store.get(sid)! }),
    update: async (params: Record<string, string>) => {
      updates.push({ sid, params });
      const next = { ...store.get(sid)!, ...params };
      if (opts.dropFallback === sid) next.voiceFallbackUrl = store.get(sid)!.voiceFallbackUrl;
      store.set(sid, next);
      return next;
    },
  }), { list: async () => [...store.values()].map(n => ({ ...n })) });
  return { client: { incomingPhoneNumbers } as never, updates, store };
}
const sid = (n: number) => "PN" + String(n).repeat(32);
const onCape = { voiceUrl: want.voiceUrl, statusCallback: want.statusCallback };

describe("setting the Bin on Cape's numbers (the attach path, mocked client)", () => {
  it("sets the fallback, POST, on each number pointed at Cape, read back; one already on it is left alone", async () => {
    const { client, updates, store } = fakeAccount([
      { sid: sid(1), e164: "+27100000001", ...onCape },
      { sid: sid(2), e164: "+27100000002", ...onCape, voiceFallbackUrl: BIN2 },
      { sid: sid(3), e164: "+27100000003", ...onCape, voiceFallbackUrl: "https://old.example.com/fallback" },
    ]);
    const result = await applyTwilioFallback(client, want, ["+27100000001", "+27100000002", "+27100000003"]);
    expect(result).toEqual([{ e164: "+27100000001", status: "attached" }, { e164: "+27100000002", status: "already" }, { e164: "+27100000003", status: "attached" }]);
    expect(updates.map(u => u.sid)).toEqual([sid(1), sid(3)]);
    expect(updates[0].params).toMatchObject({ voiceFallbackUrl: BIN2, voiceFallbackMethod: "POST", voiceUrl: want.voiceUrl, statusCallback: want.statusCallback });
    expect(store.get(sid(3))!.voiceFallbackUrl).toBe(BIN2);
  });

  it("leaves a number that is not on the account or answers elsewhere, and says so", async () => {
    const { client, updates } = fakeAccount([{ sid: sid(4), e164: "+27100000004", voiceUrl: "https://elsewhere.example.com/voice" }]);
    expect(await applyTwilioFallback(client, want, ["+27100000004", "+27100000009"]))
      .toEqual([{ e164: "+27100000004", status: "not_pointed_here" }, { e164: "+27100000009", status: "not_pointed_here" }]);
    expect(updates).toEqual([]);
  });

  it("a number whose fallback does not read back is said per number, never counted as set", async () => {
    const { client } = fakeAccount([{ sid: sid(5), e164: "+27100000005", ...onCape, voiceFallbackUrl: "https://old.example.com/fallback" },
      { sid: sid(6), e164: "+27100000006", ...onCape }], { dropFallback: sid(5) });
    expect(await applyTwilioFallback(client, want, ["+27100000005", "+27100000006"]))
      .toEqual([{ e164: "+27100000005", status: "not_applied", readsBack: "https://old.example.com/fallback" }, { e164: "+27100000006", status: "attached" }]);
  });

  it("a refused key is thrown for twilioRefusal, not swallowed", async () => {
    const client = { incomingPhoneNumbers: Object.assign(() => ({}), { list: async () => { throw Object.assign(new Error("auth"), { status: 401 }); } }) } as never;
    await expect(applyTwilioFallback(client, want, ["+27100000001"])).rejects.toMatchObject({ status: 401 });
  });

  it("attaching a free number with a saved Bin sets webhooks and fallback in one request; with none saved, the fallback is not touched", async () => {
    const free = { sid: sid(7), e164: "+27100000007", voiceUrl: "https://demo.twilio.com/welcome/voice/", voiceFallbackUrl: "https://mine.example.com/fb" };
    const a = fakeAccount([free]);
    const read = (acct: typeof a) => readTwilioNumber(acct.client, sid(7));
    const done = await pointTwilioNumber(a.client, (await read(a))!, want, false);
    expect(done.status).toBe("attached");
    expect(a.updates).toHaveLength(1);
    expect(a.updates[0].params).toMatchObject({ voiceUrl: want.voiceUrl, voiceFallbackUrl: BIN2, voiceFallbackMethod: "POST" });

    const b = fakeAccount([free]);
    await pointTwilioNumber(b.client, (await read(b))!, capeWebhooks("https://calls.example.com"), false);
    expect(b.updates[0].params).not.toHaveProperty("voiceFallbackUrl");
    expect(b.store.get(sid(7))!.voiceFallbackUrl).toBe("https://mine.example.com/fb");
  });
});
