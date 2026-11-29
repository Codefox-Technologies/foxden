import { afterEach, describe, expect, it, vi } from "vitest";
import { httpMedia } from "./recording";

/** Full review (security M11): the recording download read whatever came back into memory, with no bound. */
const stream = (chunks: number, size: number) => new ReadableStream<Uint8Array>({
  start(c) { for (let i = 0; i < chunks; i++) c.enqueue(new Uint8Array(size)); c.close(); } });

describe("security M11: the Telnyx media download is bounded", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("refuses a body past the cap, by its length or as it streams", async () => {
    vi.stubGlobal("fetch", async () => new Response(stream(4, 1024), { status: 200, headers: { "content-length": "4096" } }));
    await expect(httpMedia("https://media.example/a.mp3", 2048)).rejects.toThrow("recording_too_large");
    vi.stubGlobal("fetch", async () => new Response(stream(4, 1024), { status: 200 }));
    await expect(httpMedia("https://media.example/a.mp3", 2048)).rejects.toThrow("recording_too_large");
  });
  it("reads a body under it whole", async () => {
    vi.stubGlobal("fetch", async () => new Response(stream(2, 1024), { status: 200 }));
    const got = await httpMedia("https://media.example/a.mp3", 4096);
    expect([got.status, got.body.length]).toEqual([200, 2048]);
  });
});
