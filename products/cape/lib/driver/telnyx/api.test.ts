import { afterEach, describe, expect, it, vi } from "vitest";
import { telnyxApi, TelnyxApiError } from "./api";
import { telnyxMutations } from "./executor";
import { telnyxDeviceCredentials } from "./device";
import { telnyxReads } from "./reads";

/**
 * Reliability A: Telnyx limits each endpoint per second (measured live `x-ratelimit-limit`): a single TeXML
 * call read 1/s, the Calls list 2/s, `/v2/phone_numbers` 4/s, the credential connection, the TeXML app and the
 * balance 5/s, telephony credentials 10/s. Its gateway answers 429 (`x-envoy-ratelimited: true`, `x-ratelimit-reset`
 * in seconds, no `Retry-After`) before the request reaches the service. The client waits that out and asks again —
 * bounded, inside the request's own time budget — for reads and convergent writes only.
 */
const ACCOUNT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const CALL = "v3:CustomerCustomerCustomerC_0123";
const CONFERENCE = "3f2d7a8e-0d4c-4a5e-9f1b-2c3d4e5f6a7b";

type Reply = { status: number; headers?: Record<string, string>; body?: unknown };
const limited = (headers: Record<string, string> = { "x-ratelimit-reset": "1" }): Reply =>
  ({ status: 429, headers: { "x-envoy-ratelimited": "true", "x-ratelimit-limit": "1, 1;w=1", "x-ratelimit-remaining": "0", ...headers },
    body: { errors: [{ code: "10011", title: "Too many requests" }] } });
const ok = (body: unknown = {}): Reply => ({ status: 200, body });

/** A fetch that answers each request with the next scripted reply, and a clock the client's waits advance. */
function world(replies: Reply[]) {
  const sent: Array<{ method: string; path: string }> = [];
  const waits: number[] = [];
  let clock = 1_000_000;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ method: String(init.method), path: new URL(url).pathname });
    const r = replies.shift() ?? ok();
    const text = typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {});
    return new Response(r.status === 204 ? null : text, { status: r.status, headers: { "content-type": "application/json", ...r.headers } });
  }));
  const api = (timeoutMs?: number) => telnyxApi({ apiKey: "k", base: "https://telnyx.test.invalid", timeoutMs,
    now: () => clock, sleep: async ms => { waits.push(ms); clock += ms; }, jitterMs: () => 0, onRateLimited: () => {} });
  return { sent, waits, api };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("the Telnyx client waits out a 429 on a read or a convergent write", () => {
  it("a read answered 429 then 200: waits the window `x-ratelimit-reset` names, asks once more, and returns the answer", async () => {
    const w = world([limited(), ok({ status: "completed" })]);
    expect(await w.api().get(`/v2/texml/Accounts/${ACCOUNT}/Calls/${CALL}`)).toEqual({ status: "completed" });
    expect(w.sent).toHaveLength(2);
    expect(w.waits).toEqual([1000]);
  });

  it("`Retry-After` wins over `x-ratelimit-reset` where Telnyx sends it", async () => {
    const w = world([limited({ "retry-after": "2", "x-ratelimit-reset": "1" }), ok()]);
    await w.api(5000).get("/v2/balance");
    expect(w.waits).toEqual([2000]);
  });

  it("bounded: three 429s in a row are the 429, after three requests", async () => {
    const w = world([limited(), limited(), limited(), ok()]);
    const error = await w.api(10_000).get("/v2/phone_numbers").catch(e => e);
    expect(error).toBeInstanceOf(TelnyxApiError);
    expect((error as TelnyxApiError).status).toBe(429);
    expect(w.sent).toHaveLength(3);
    expect(w.waits).toEqual([1000, 1000]);
  });

  it("never past the request's own time budget: a wait that would leave too little for the retry is not taken", async () => {
    const w = world([limited(), ok()]);
    const error = await w.api(1000).get(`/v2/texml/Accounts/${ACCOUNT}/Calls/${CALL}`).catch(e => e);
    expect((error as TelnyxApiError).status).toBe(429);
    expect(w.sent).toHaveLength(1);
    expect(w.waits).toEqual([]);
  });

  it("a wait longer than the cap is not taken (a reset of a minute is not a retry)", async () => {
    const w = world([limited({ "x-ratelimit-reset": "60" }), ok()]);
    await expect(w.api(120_000).get("/v2/balance")).rejects.toMatchObject({ status: 429 });
    expect(w.sent).toHaveLength(1);
  });

  it("other refusals are never retried: 404, 500, 422", async () => {
    for (const status of [404, 500, 422]) {
      const w = world([{ status }, ok()]);
      await expect(w.api().get("/v2/balance")).rejects.toMatchObject({ status });
      expect(w.sent).toHaveLength(1);
      vi.unstubAllGlobals();
    }
  });

  it("DELETE and PATCH are convergent and retried; a POST is retried only where its caller says it may be", async () => {
    let w = world([limited(), { status: 204 }]);
    await w.api().delete("/v2/telephony_credentials/c1");
    expect(w.sent.map(s => s.method)).toEqual(["DELETE", "DELETE"]);
    w = world([limited(), ok({ data: {} })]);
    await w.api().patchJson("/v2/telephony_credentials/c1", { expires_at: "x" });
    expect(w.sent).toHaveLength(2);
    w = world([limited(), ok()]);
    await expect(w.api().postForm("/v2/texml/x", { a: "b" })).rejects.toMatchObject({ status: 429 });
    expect(w.sent).toHaveLength(1);
    w = world([limited(), ok()]);
    await w.api().postForm("/v2/texml/x", { a: "b" }, { retry: true });
    expect(w.sent).toHaveLength(2);
  });
});

describe("which Telnyx requests the engine retries on a 429", () => {
  const hold = { accountSid: ACCOUNT, conferenceSid: CONFERENCE, callSid: CALL, hold: true };
  it("the hold update and the termination are convergent: retried inside their 5 s", async () => {
    let w = world([limited(), ok({ hold: true })]);
    await telnyxMutations(w.api(), ACCOUNT, "https://calls.test.invalid").hold(hold);
    expect(w.sent).toHaveLength(2);
    w = world([limited(), ok()]);
    await telnyxMutations(w.api(), ACCOUNT, "https://calls.test.invalid").terminate({ accountSid: ACCOUNT, callSid: CALL });
    expect(w.sent).toHaveLength(2);
  });

  it("the hold read-back and every reconciler read are reads: retried", async () => {
    const w = world([limited(), ok({ hold: true, status: "in-progress" }), limited(), ok({ status: "completed" })]);
    const reads = telnyxReads(w.api(), ACCOUNT, "app", "conn");
    expect(await reads.fetchParticipant(ACCOUNT, CONFERENCE, CALL)).toEqual({ hold: true });
    expect(await reads.fetchCall(ACCOUNT, CALL)).toEqual({ status: "completed" });
    expect(w.sent).toHaveLength(4);
  });

  it("review F1b: a conference's own status is read (an ended one is `completed`), and its 404 is absent-now", async () => {
    const w = world([limited(), ok({ sid: CONFERENCE, status: "completed", reason_conference_ended: "last-participant-left" }),
      { status: 404, body: { errors: [{ code: "20100", title: "Resource not found" }] } }]);
    const reads = telnyxReads(w.api(), ACCOUNT, "app", "conn");
    expect(await reads.fetchConference!(ACCOUNT, CONFERENCE)).toEqual({ status: "completed" });
    expect(await reads.fetchConference!(ACCOUNT, CONFERENCE)).toBeNull();
    expect(w.sent.map(s => s.path)).toEqual(Array(3).fill(`/v2/texml/Accounts/${ACCOUNT}/Conferences/${CONFERENCE}`));
    await expect(reads.fetchConference!("another", CONFERENCE)).rejects.toThrow("read_account_mismatch");
  });

  it("final gate: a conference ended long ago answers 422 90019 \"Conference has already ended\" — that is completed; any other 422 still throws", async () => {
    // Seen live on the spike (int_cLx6DktM53llczdP's room, ended the evening before): the room read failed
    // every tick on this 422, so the call it exists to close stayed live.
    const ended = { status: 422, body: { errors: [{ code: "90019", title: "Conference has already ended", detail: "This conference is no longer active and can't receive commands." }] } };
    const w = world([ended, { status: 422, body: { errors: [{ code: "10015", title: "Invalid value" }] } }]);
    const reads = telnyxReads(w.api(), ACCOUNT, "app", "conn");
    expect(await reads.fetchConference!(ACCOUNT, CONFERENCE)).toEqual({ status: "completed" });
    await expect(reads.fetchConference!(ACCOUNT, CONFERENCE)).rejects.toMatchObject({ status: 422 });
  });

  it("sent once, never retried: the redirect, the external origination and the recording start (a 429 is their dispatcher's provider-rejection)", async () => {
    const mutations = (w: ReturnType<typeof world>) => telnyxMutations(w.api(), ACCOUNT, "https://calls.test.invalid");
    let w = world([limited(), ok()]);
    await expect(mutations(w).redirect({ accountSid: ACCOUNT, callSid: CALL, twiml: "<Response/>" })).rejects.toMatchObject({ status: 429 });
    expect(w.sent).toHaveLength(1);
    w = world([limited(), ok({ call_sid: CALL })]);
    await expect(mutations(w).originateIntoSession({ accountSid: ACCOUNT, conferenceSid: CONFERENCE, to: "+27215550100", from: "+14125550123",
      label: "leg_aaaaaaaaaaaaaaaa", ringTimeoutSeconds: 30, maxSeconds: 600 })).rejects.toMatchObject({ status: 429 });
    expect(w.sent).toHaveLength(1);
    w = world([limited(), ok({ sid: "3f2d7a8e-0d4c-4a5e-9f1b-2c3d4e5f6a7c" })]);
    await expect(mutations(w).startRecording({ accountSid: ACCOUNT, callSid: CALL, channels: 2 })).rejects.toMatchObject({ status: 429 });
    expect(w.sent).toHaveLength(1);
  });

  it("a device-token mint rides out a 429 on any of its credential requests (10/s, shared by every console)", async () => {
    const connection = { data: { webhook_event_url: "https://calls.test.invalid/api/voice/telnyx/agent-join", webhook_api_version: "texml",
      sip_uri_calling_preference: "disabled", outbound: { call_parking_enabled: true } } };
    const w = world([ok(connection), limited(), ok({ data: [] }), limited(), { status: 201, body: { data: { id: "c1", sip_username: "gencred1" } } },
      limited(), { status: 201, body: "a.b.c" }]);
    const minted = await telnyxDeviceCredentials(w.api(5000), "conn", "https://calls.test.invalid/api/voice/telnyx/agent-join")
      .mint({ agentSessionId: "ses_AAAAAAAAAAAAAAAA", purpose: "call" });
    expect(minted).toMatchObject({ token: "a.b.c", identity: "gencred1" });
    expect(w.sent.map(s => s.method)).toEqual(["GET", "GET", "GET", "POST", "POST", "POST", "POST"]);
  });
});

describe("stage 3a: a 4xx's own reason", () => {
  it("is Telnyx's first error — its code, then detail or title — bounded, with long digit runs elided", async () => {
    const { providerReason } = await import("./api");
    expect(providerReason(JSON.stringify({ errors: [{ code: "10015", title: "Bad Request", detail: "The number +14125550123 is not allowed" }] })))
      .toBe("10015 The number +… is not allowed");
    expect(providerReason(JSON.stringify({ errors: [{ code: 90034, title: "Unprocessable" }] }))).toBe("90034 Unprocessable");
    expect(providerReason("<html>nope</html>")).toBeNull();
    expect(providerReason(JSON.stringify({ errors: [] }))).toBeNull();
  });
});
