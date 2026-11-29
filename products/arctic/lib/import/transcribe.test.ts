import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../bot/fleet", () => ({ primaryBotServiceUrl: () => "http://bot:4000" }));
vi.mock("../deployment", () => ({ botServiceSecret: () => "sekret" }));
vi.mock("../long-post", () => ({ postFileAndWait: vi.fn() }));
const post = vi.mocked((await import("../long-post")).postFileAndWait);
const { transcribeImportAudio, ImportTranscribeError } = await import("./transcribe");

const ok = (body: unknown) => ({ status: 200, retryAfter: null, body });
const SEGS = { duration: 12.5, segments: [{ start: 0, end: 2, text: " hello " }, { start: 2, end: 3, text: "" }, { start: 3, end: 1, text: "bad" }] };

beforeEach(() => {
  post.mockReset();
  vi.useRealTimers();
});

describe("transcribeImportAudio", () => {
  it("posts the flac with the secret and parses the segments", async () => {
    post.mockResolvedValueOnce(ok(SEGS));
    const out = await transcribeImportAudio("/tmp/a.flac");
    expect(out).toEqual({ durationSec: 12.5, segments: [{ start: 0, end: 2, text: "hello" }] });
    expect(post).toHaveBeenCalledWith("http://bot:4000/transcribe", { "X-Bot-Secret": "sekret" }, "/tmp/a.flac", "audio/flac", expect.any(Number));
    expect(post.mock.calls[0]![4]).toBe(125 * 60_000);
  });

  it("waits out a 503 and then succeeds", async () => {
    vi.useFakeTimers();
    post.mockResolvedValueOnce({ status: 503, retryAfter: "2", body: null }).mockResolvedValueOnce(ok(SEGS));
    const p = transcribeImportAudio("/tmp/a.flac");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect((await p).segments).toHaveLength(1);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("does not retry a 413 and says why", async () => {
    post.mockResolvedValueOnce({ status: 413, retryAfter: null, body: null });
    const err = await transcribeImportAudio("/tmp/a.flac").catch((e) => e);
    expect(err).toBeInstanceOf(ImportTranscribeError);
    expect(err).toMatchObject({ message: "This recording is too long to transcribe.", retryable: false });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("says an old bot-service needs an update on 404 and 405", async () => {
    for (const status of [404, 405]) {
      post.mockResolvedValueOnce({ status, retryAfter: null, body: null });
      const err = await transcribeImportAudio("/tmp/a.flac").catch((e) => e);
      expect(err).toMatchObject({ message: "This server's transcription service needs an update before it can import recordings.", retryable: false });
    }
  });

  it("fails an empty result without retrying", async () => {
    post.mockResolvedValueOnce(ok({ duration: 3, segments: [] }));
    const err = await transcribeImportAudio("/tmp/a.flac").catch((e) => e);
    expect(err).toMatchObject({ message: "No speech was found in this recording.", retryable: false });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("gives up on repeated 502 and connection failures as retryable", async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    post.mockResolvedValueOnce({ status: 502, retryAfter: null, body: null }).mockRejectedValue(new Error("ECONNREFUSED"));
    const p = transcribeImportAudio("/tmp/a.flac").catch((e) => e);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    const err = await p;
    expect(err).toBeInstanceOf(ImportTranscribeError);
    expect(err.retryable).toBe(true);
    expect(post).toHaveBeenCalledTimes(6);
    log.mockRestore();
  });

  it("stops on the signal, between attempts and in the wait", async () => {
    const ac = new AbortController();
    post.mockResolvedValueOnce({ status: 503, retryAfter: "60", body: null });
    const p = transcribeImportAudio("/tmp/a.flac", { signal: ac.signal }).catch((e) => e);
    await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    expect((await p).name).toBe("AbortError");
    expect(post).toHaveBeenCalledTimes(1);
    await expect(transcribeImportAudio("/tmp/a.flac", { signal: ac.signal })).rejects.toBeTruthy();
  });
});
