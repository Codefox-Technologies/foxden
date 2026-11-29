import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

// bot.ts guards itself with `import "server-only"`; stub it (same as bot-stop.test.ts).
vi.mock("server-only", () => ({}));

const { probeBot } = await import("./bot");

/** The registry's own miss, as bot-service/src/server.ts sends it. */
const REGISTRY_404 = JSON.stringify({ error: "Not found" });

function stubAnswer(answer: () => Response | Promise<Response>) {
  const calls: { url: string; method: string; secret: string | null }[] = [];
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      secret: new Headers(init?.headers).get("X-Bot-Secret"),
    });
    return answer();
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.BOT_SERVICE_URLS;
  delete process.env.BOT_SERVICE_SECRET;
});

describe("probeBot", () => {
  it("reads 200 as alive, asking the owning instance with the secret", async () => {
    process.env.BOT_SERVICE_URLS = "http://a:8787,http://b:8787";
    process.env.BOT_SERVICE_SECRET = "s3cret";
    const calls = stubAnswer(() => Response.json({ id: "bot_1", status: "recording" }));

    expect(await probeBot("bot_1", "http://b:8787")).toEqual({ answer: "alive" });
    expect(calls).toEqual([{ url: "http://b:8787/bots/bot_1", method: "GET", secret: "s3cret" }]);
  });

  it("reads the registry's own 404 as gone", async () => {
    process.env.BOT_SERVICE_URLS = "http://a:8787";
    stubAnswer(() => new Response(REGISTRY_404, { status: 404 }));

    expect(await probeBot("bot_1", "http://a:8787")).toEqual({ answer: "gone" });
  });

  it("does not read any other 404 as gone", async () => {
    // A proxy, or a server without the route, 404s every path. Reading that as
    // "gone" would end every live meeting on the instance at once.
    process.env.BOT_SERVICE_URLS = "http://a:8787";
    const others = [
      new Response(null, { status: 404 }),
      new Response("<html>Not Found</html>", { status: 404 }),
      Response.json({ message: "Route GET:/bots/bot_1 not found", error: "Not Found", statusCode: 404 }, { status: 404 }),
    ];
    for (const res of others) {
      stubAnswer(() => res);
      expect(await probeBot("bot_1", "http://a:8787")).toEqual({ answer: "unknown" });
    }
  });

  it("reads every other answer, and no answer, as unknown", async () => {
    process.env.BOT_SERVICE_URLS = "http://a:8787";
    for (const status of [401, 429, 500, 502, 503]) {
      stubAnswer(() => new Response(REGISTRY_404, { status }));
      expect(await probeBot("bot_1", "http://a:8787")).toEqual({ answer: "unknown" });
    }
    stubAnswer(() => {
      throw new Error("ECONNREFUSED");
    });
    expect(await probeBot("bot_1", "http://a:8787")).toEqual({ answer: "unknown" });
  });

  it("never asks an instance this deployment is not configured with", async () => {
    // A stale row naming a removed box, or a fleet configured empty: its 404
    // would say nothing about this bot.
    process.env.BOT_SERVICE_URLS = "http://a:8787";
    const calls = stubAnswer(() => new Response(REGISTRY_404, { status: 404 }));

    expect(await probeBot("bot_1", "http://gone-box:8787")).toEqual({ answer: "unknown" });
    delete process.env.BOT_SERVICE_URLS;
    expect(await probeBot("bot_1", "http://a:8787")).toEqual({ answer: "unknown" });
    expect(calls).toHaveLength(0);
  });

  it("matches the bot-service's registry miss", () => {
    // The app cannot import the bot-service package, so read the route off its
    // source. If its 404 changes, probeBot would stop finding lost bots (it
    // fails toward "unknown"), so this fails first.
    const src = readFileSync(new URL("../bot-service/src/server.ts", import.meta.url), "utf8");
    const start = src.indexOf('app.get("/bots/:id"');
    expect(start).toBeGreaterThan(-1);
    const route = src.slice(start, src.indexOf("\n});", start));
    expect(route).toContain("if (!entry) {");
    expect(route).toContain("return reply.code(404).send(registryMiss(ended));");
    const miss = readFileSync(new URL("../bot-service/src/finishedOutcomes.ts", import.meta.url), "utf8");
    expect(miss).toContain('return ended ? { error: "Not found", ended } : { error: "Not found" };');
  });
});

describe("probeBot ended", () => {
  const miss = (ended: unknown) => new Response(JSON.stringify({ error: "Not found", ended }), { status: 404 });

  it("passes on how the bot ended when its instance remembers", async () => {
    process.env.BOT_SERVICE_URLS = "http://a:8787";
    stubAnswer(() =>
      miss({ status: "failed", code: "join_blocked", reason: "  No guests.  ", endedAt: 1, captureStoppedAt: 5_000 }),
    );
    expect(await probeBot("bot_1", "http://a:8787")).toEqual({
      answer: "gone",
      ended: { status: "failed", code: "join_blocked", reason: "No guests.", captureStoppedAt: 5_000 },
    });

    stubAnswer(() => miss({ status: "done", endedAt: 1 }));
    expect(await probeBot("bot_1", "http://a:8787")).toEqual({ answer: "gone", ended: { status: "done" } });
  });

  it("drops a code this app does not know, and a done's failure fields", async () => {
    process.env.BOT_SERVICE_URLS = "http://a:8787";
    stubAnswer(() => miss({ status: "failed", code: "from_a_newer_bot", reason: "x".repeat(400) }));
    expect(await probeBot("bot_1", "http://a:8787")).toEqual({
      answer: "gone",
      ended: { status: "failed", reason: "x".repeat(300) },
    });

    stubAnswer(() => miss({ status: "done", code: "bad_link", reason: "stale" }));
    expect(await probeBot("bot_1", "http://a:8787")).toEqual({ answer: "gone", ended: { status: "done" } });
  });

  it("reads a malformed record as a plain gone, never as unknown", async () => {
    // The 404 itself is still the registry's: the bot is gone either way.
    process.env.BOT_SERVICE_URLS = "http://a:8787";
    for (const ended of [null, "failed", { status: "recording" }]) {
      stubAnswer(() => miss(ended));
      expect(await probeBot("bot_1", "http://a:8787")).toEqual({ answer: "gone" });
    }
    for (const captureStoppedAt of ["soon", 0, 1e20]) {
      stubAnswer(() => miss({ status: "done", captureStoppedAt }));
      expect(await probeBot("bot_1", "http://a:8787")).toEqual({ answer: "gone", ended: { status: "done" } });
    }
  });
});
