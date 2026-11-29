import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeCallbacks, requestChatReply } from "./callbacks.js";

vi.mock("./config.js", () => ({ config: { secret: "test-secret" } }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("transcript callbacks", () => {
  it("preserves an optional opaque speakerId in the signed callback body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const callbacks = makeCallbacks("https://app.test/api/webhooks/bot", "bot_1");
    await callbacks.transcript({
      id: "c1",
      t: 15,
      speakerId: "meet:csrc:42",
      speaker: "Alice",
      text: "Hello.",
    });

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({
      type: "transcript",
      botId: "bot_1",
      segment: {
        id: "bot_1:c1",
        t: 15,
        speakerId: "meet:csrc:42",
        speaker: "Alice",
        text: "Hello.",
      },
    });
  });

  it("keeps legacy name-only transcript callbacks valid", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const callbacks = makeCallbacks("https://app.test/api/webhooks/bot", "bot_1");
    await callbacks.transcript({ id: "c2", t: 30, speaker: "Bob", text: "Hi." });

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(init.body)).segment).toEqual({
      id: "bot_1:c2",
      t: 30,
      speaker: "Bob",
      text: "Hi.",
    });
  });

  it("prefixes ids with the bot, so a rejoin's fresh c0 is not the old bot's c0", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await makeCallbacks("https://app.test/cb", "bot_a").transcript({ id: "c0s0", t: 0, speaker: "A", text: "x" });
    await makeCallbacks("https://app.test/cb", "bot_b").transcript({ id: "c0s0", t: 0, speaker: "A", text: "y" });
    // An id-less segment stays id-less: the app mints one.
    await makeCallbacks("https://app.test/cb", "bot_b").transcript({ t: 1, speaker: "A", text: "z" });

    const ids = fetchMock.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)).segment.id);
    expect(ids).toEqual(["bot_a:c0s0", "bot_b:c0s0", undefined]);
  });
});

describe("notice callback", () => {
  it("tells the app whether the recording notice reached the chat", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const callbacks = makeCallbacks("https://app.test/api/webhooks/bot", "bot_1");
    await callbacks.notice?.(false);

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({ type: "notice", botId: "bot_1", delivered: false });
  });
});

describe("delivery through the outbox", () => {
  it("resolves while the app hangs, so a stalled app never stalls the worker", async () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetchMock);

    const callbacks = makeCallbacks("https://app.test/cb", "bot_1");
    await expect(callbacks.transcript({ id: "c0", t: 0, speaker: "A", text: "x" })).resolves.toBeUndefined();
    await expect(callbacks.status("done")).resolves.toBeUndefined();
    // One in flight; "done" waits behind the line it closes.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries with the same bytes under the same signature", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("restarting", { status: 503 }))
      .mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const callbacks = makeCallbacks("https://app.test/cb", "bot_1");
    await callbacks.status("done");
    await vi.advanceTimersByTimeAsync(1_200);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [first, second] = fetchMock.mock.calls.map((c) => c[1] as RequestInit);
    expect(second.body).toBe(first.body);
    expect(second.headers).toEqual(first.headers);
    const expected = createHmac("sha256", "test-secret").update(String(first.body)).digest("hex");
    expect((first.headers as Record<string, string>)["x-bot-signature"]).toBe(expected);
  });

  it("flush waits for the queue and reports counts", async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const callbacks = makeCallbacks("https://app.test/cb", "bot_1");
    await callbacks.transcript({ id: "c0", t: 0, speaker: "A", text: "x" });
    await callbacks.status("done");
    const flushed = callbacks.flush!(30_000);
    await vi.advanceTimersByTimeAsync(1_200);

    expect(await flushed).toEqual({
      delivered: 2,
      retried: 1,
      rejected: 0,
      exhausted: 0,
      overflowed: 0,
      abandoned: 0,
      pending: 0,
    });
  });
});

describe("how the meeting went", () => {
  const summary = {
    wallSec: 1800,
    cpuSec: 540,
    avgCores: 0.3,
    peakWindowCores: 0.9,
    peakMemMb: 1200,
    peakAnonMb: 800,
    samples: 120,
  };
  const bodies = (fetchMock: { mock: { calls: unknown[][] } }) =>
    fetchMock.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)));

  it("puts the noted details on the terminal status, and only there", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const callbacks = makeCallbacks("https://app.test/cb", "bot_1");
    callbacks.detail?.({ meetDevice: { httpStatus: 200, flag: 0 } });
    await callbacks.status("in_call");
    callbacks.detail?.({ endReason: "alone" });
    await callbacks.status("done");
    await callbacks.flush!(1_000);

    expect(bodies(fetchMock)).toEqual([
      { type: "status", botId: "bot_1", status: "in_call" },
      {
        type: "status",
        botId: "bot_1",
        status: "done",
        endReason: "alone",
        meetDevice: { httpStatus: 200, flag: 0 },
      },
    ]);
  });

  it("leaves a failure's reason and code as they were, with Meet's answer beside them", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const callbacks = makeCallbacks("https://app.test/cb", "bot_1");
    callbacks.detail?.({ meetDevice: { httpStatus: 200, flag: 2 } });
    await callbacks.status("failed", "Google Meet wouldn't let the bot in", "join_blocked");
    await callbacks.flush!(1_000);

    expect(bodies(fetchMock)).toEqual([
      {
        type: "status",
        botId: "bot_1",
        status: "failed",
        reason: "Google Meet wouldn't let the bot in",
        code: "join_blocked",
        meetDevice: { httpStatus: 200, flag: 2 },
      },
    ]);
  });

  it("sends the usage report after the terminal status, however early it was given", async () => {
    vi.useFakeTimers();
    // The app refuses the usage report for a while; the status must not wait on it.
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) =>
      JSON.parse(String(init.body)).type === "usage"
        ? new Response("busy", { status: 503 })
        : new Response(null, { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const callbacks = makeCallbacks("https://app.test/cb", "bot_1");
    callbacks.usage?.(summary);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalled();

    await callbacks.status("done");
    await vi.advanceTimersByTimeAsync(0);
    expect(bodies(fetchMock).map((b) => b.type)).toEqual(["status", "usage"]);
    expect(bodies(fetchMock)[1]).toEqual({ type: "usage", botId: "bot_1", usage: summary });
  });

  it("sends the usage report at flush when no terminal status came", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const callbacks = makeCallbacks("https://app.test/cb", "bot_1");
    callbacks.usage?.(summary);
    await callbacks.flush!(1_000);
    // A report that only arrives after the flush (a cancelled join's teardown
    // still unwinding) goes straight out.
    const late = makeCallbacks("https://app.test/cb", "bot_2");
    await late.flush!(1_000);
    late.usage?.(summary);
    await late.flush!(1_000);

    expect(bodies(fetchMock)).toEqual([
      { type: "usage", botId: "bot_1", usage: summary },
      { type: "usage", botId: "bot_2", usage: summary },
    ]);
  });
});

describe("chat command requests", () => {
  it("is one request, never queued or retried", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(new Response("boom", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(await requestChatReply("https://app.test/cb", "bot_1", "ask", "what next?")).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
