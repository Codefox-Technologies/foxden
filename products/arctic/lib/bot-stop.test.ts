import { describe, it, expect, afterEach, vi } from "vitest";

// bot.ts guards itself with `import "server-only"` (it holds the bot secret), and
// that guard isn't resolvable under vitest. Stub it rather than weaken it — same
// approach as lib/bot/fleet.test.ts.
vi.mock("server-only", () => ({}));

const { stopBot } = await import("./bot");

interface Call {
  url: string;
  method?: string;
  secret?: string;
}

/**
 * Record every DELETE the stop makes. `status` decides what each instance answers;
 * "down" refuses the connection the way an unreachable box does.
 */
function stubFleet(byUrl: Record<string, number | "down">): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const base = Object.keys(byUrl).find((b) => url.startsWith(b));
    calls.push({
      url,
      method: init?.method,
      secret: new Headers(init?.headers).get("X-Bot-Secret") ?? undefined,
    });
    const answer = base ? byUrl[base] : 404;
    if (answer === "down") throw new Error("ECONNREFUSED");
    return new Response(null, { status: answer });
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.BOT_SERVICE_URLS;
  delete process.env.BOT_SERVICE_SECRET;
});

describe("stopBot", () => {
  it("asks only the instance that ran the meeting", async () => {
    process.env.BOT_SERVICE_URLS = "http://a:8787,http://b:8787,http://c:8787";
    const calls = stubFleet({ "http://b:8787": 200 });

    await stopBot("bot_1", "http://b:8787");

    // The registry is per-instance: asking the others would 404 for no reason.
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://b:8787/bots/bot_1");
    expect(calls[0].method).toBe("DELETE");
  });

  it("sends the shared secret, which the endpoint requires", async () => {
    process.env.BOT_SERVICE_SECRET = "s3cret";
    const calls = stubFleet({ "http://a:8787": 200 });

    await stopBot("bot_1", "http://a:8787");

    expect(calls[0].secret).toBe("s3cret");
  });

  it("treats a bot that already finished as stopped", async () => {
    // 404 means it's gone from the registry — which is what the caller wanted.
    stubFleet({ "http://a:8787": 404 });
    await expect(stopBot("bot_gone", "http://a:8787")).resolves.toBeUndefined();
  });

  it("sweeps the fleet when the origin wasn't recorded", async () => {
    // True of meetings dispatched before botOrigin existed: the only way to find
    // the bot is to ask around, stopping at whoever owns it.
    process.env.BOT_SERVICE_URLS = "http://a:8787,http://b:8787,http://c:8787";
    const calls = stubFleet({ "http://a:8787": 404, "http://b:8787": 200, "http://c:8787": 200 });

    await stopBot("bot_1", null);

    expect(calls.map((c) => c.url)).toEqual([
      "http://a:8787/bots/bot_1", // not ours
      "http://b:8787/bots/bot_1", // stopped here — c is never asked
    ]);
  });

  it("keeps going past an unreachable instance", async () => {
    process.env.BOT_SERVICE_URLS = "http://a:8787,http://b:8787";
    const calls = stubFleet({ "http://a:8787": "down", "http://b:8787": 200 });

    await stopBot("bot_1", null);

    expect(calls).toHaveLength(2);
  });

  it("resolves even when nothing can be reached", async () => {
    // One dead box must not block the stop — the worker's own hard cap still
    // ends it, and throwing here would only strand the UI.
    process.env.BOT_SERVICE_URLS = "http://a:8787,http://b:8787";
    stubFleet({ "http://a:8787": "down", "http://b:8787": "down" });

    await expect(stopBot("bot_1", null)).resolves.toBeUndefined();
  });

  it("url-encodes the bot id", async () => {
    const calls = stubFleet({ "http://a:8787": 200 });
    await stopBot("bot/../evil", "http://a:8787");
    expect(calls[0].url).toBe("http://a:8787/bots/bot%2F..%2Fevil");
  });
});
