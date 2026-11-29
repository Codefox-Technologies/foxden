import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const refs = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("./db", () => ({ listMeetingBotRefs: async () => refs.value }));
vi.mock("./bot/fleet", () => ({ botServiceUrls: () => ["http://bot-service:8787"] }));

const { orphanStems, sweepOrphanRecordings } = await import("./recording-sweep");

const HOUR = 60 * 60 * 1000;
const now = Date.parse("2026-09-21T12:00:00Z");
const live = { botIds: new Set(["bot_live"]), recordingIds: new Set(["kept1"]) };

describe("orphanStems", () => {
  it("picks an old file whose bot and recording id no meeting names", () => {
    expect(orphanStems([{ stem: "bot_gone-aa11", mtimeMs: now - 2 * HOUR }], live, now)).toEqual(["bot_gone-aa11"]);
    expect(orphanStems([{ stem: "bot_gone", mtimeMs: now - 2 * HOUR }], live, now)).toEqual(["bot_gone"]);
  });

  it("keeps a file whose bot a meeting still names", () => {
    expect(orphanStems([{ stem: "bot_live-bb22", mtimeMs: now - 2 * HOUR }], live, now)).toEqual([]);
  });

  it("keeps a rejoined meeting's earlier-bot file, found by its recording id", () => {
    expect(orphanStems([{ stem: "bot_before_rejoin-kept1", mtimeMs: now - 2 * HOUR }], live, now)).toEqual([]);
  });

  it("never passes a stem that could reshape the delete URL", () => {
    expect(orphanStems([{ stem: "../bot_gone", mtimeMs: now - 2 * HOUR }], live, now)).toEqual([]);
    expect(orphanStems([{ stem: "bot_gone?x=1", mtimeMs: now - 2 * HOUR }], live, now)).toEqual([]);
  });

  it("keeps anything inside the grace hour", () => {
    expect(orphanStems([{ stem: "bot_gone-cc33", mtimeMs: now - 10 * 60 * 1000 }], live, now)).toEqual([]);
  });
});

describe("sweepOrphanRecordings", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does nothing without a database — in-memory mode cannot tell what exists", async () => {
    refs.value = null;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await sweepOrphanRecordings(now)).toEqual({ removed: 0, failed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lists every known instance and deletes only the orphans", async () => {
    refs.value = { ...live, origins: ["http://bot-service-2:8787"] };
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(`${init?.method ?? "GET"} ${url}`);
        if (init?.method === "DELETE") return new Response("{}", { status: 200 });
        if (url.startsWith("http://bot-service-2")) return new Response("nope", { status: 503 });
        return Response.json({
          recordings: [
            { stem: "bot_live-x", mtimeMs: now - 2 * HOUR },
            { stem: "bot_gone-y", mtimeMs: now - 2 * HOUR },
          ],
        });
      }),
    );
    expect(await sweepOrphanRecordings(now)).toEqual({ removed: 1, failed: 0 });
    expect(calls).toEqual([
      "GET http://bot-service:8787/recordings",
      "DELETE http://bot-service:8787/recordings/bot_gone-y",
      "GET http://bot-service-2:8787/recordings",
    ]);
  });
});
