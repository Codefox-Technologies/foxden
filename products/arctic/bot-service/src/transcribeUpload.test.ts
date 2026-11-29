import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listRecordings } from "./recordingFiles.js";
import { TRANSCRIBE_MAX_BYTES, clearStaleUploads, registerTranscribeUpload, uploadDir } from "./transcribeUpload.js";
import { transcribeWholeFileHttp } from "./worker/stt/http.js";

vi.mock("./worker/stt/http.js", () => ({ transcribeWholeFileHttp: vi.fn() }));
const stt = vi.mocked(transcribeWholeFileHttp);

const SECRET = "s3cret";
let dir: string;
let app: FastifyInstance;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "transcribe-upload-"));
  app = Fastify();
  registerTranscribeUpload(app, { authed: (s) => s === SECRET, recordingsDir: dir });
  await app.ready();
  stt.mockReset();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

const post = (payload: Buffer, headers: Record<string, string> = {}) =>
  app.inject({
    method: "POST",
    url: "/transcribe",
    payload,
    headers: { "content-type": "audio/flac", "x-bot-secret": SECRET, ...headers },
  });
const leftovers = () => (existsSync(uploadDir(dir)) ? readdirSync(uploadDir(dir)) : []);

describe("POST /transcribe", () => {
  it("401s without the secret and never reads the body", async () => {
    const res = await post(Buffer.from("x"), { "x-bot-secret": "wrong" });
    expect(res.statusCode).toBe(401);
    expect(stt).not.toHaveBeenCalled();
    expect(leftovers()).toEqual([]);
  });

  it("411s when Content-Length is missing", async () => {
    const { Readable } = await import("node:stream");
    const res = await app.inject({
      method: "POST",
      url: "/transcribe",
      payload: Readable.from([Buffer.from("abc")]),
      headers: { "content-type": "audio/flac", "x-bot-secret": SECRET },
    });
    expect(res.statusCode).toBe(411);
    expect(stt).not.toHaveBeenCalled();
  });

  it("413s a declared size above the cap before reading", async () => {
    const res = await post(Buffer.from("x"), { "content-length": String(TRANSCRIBE_MAX_BYTES + 1) });
    expect(res.statusCode).toBe(413);
    expect(stt).not.toHaveBeenCalled();
    expect(leftovers()).toEqual([]);
  });

  it("413s a stream longer than it declared and removes the partial file", async () => {
    const res = await post(Buffer.from("0123456789"), { "content-length": "4" });
    expect(res.statusCode).toBe(413);
    expect(stt).not.toHaveBeenCalled();
    expect(leftovers()).toEqual([]);
  });

  it("streams to a temp file the sweep never lists, transcribes it, and removes it", async () => {
    const bytes = Buffer.from("fLaC-fake-audio-bytes");
    let seen: { files: string[]; body: string; timeout: number } | undefined;
    stt.mockImplementation(async (path, timeoutMs) => {
      seen = { files: leftovers(), body: readFileSync(path).toString(), timeout: timeoutMs };
      expect(listRecordings(dir)).toEqual([]);
      return { ok: true, text: "hello", durationSec: 3.5, segments: [{ start: 0, end: 3.5, text: "hello" }] } as never;
    });
    const res = await post(bytes);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ text: "hello", duration: 3.5, segments: [{ start: 0, end: 3.5, text: "hello" }] });
    expect(seen?.files).toHaveLength(1);
    expect(seen?.body).toBe(bytes.toString());
    expect(seen?.timeout).toBe(120 * 60_000);
    expect(leftovers()).toEqual([]);
  });

  it("answers 503 with Retry-After when stt is busy", async () => {
    stt.mockResolvedValue({ ok: false, busy: true, retryAfterMs: 7_500, failure: "503" });
    const res = await post(Buffer.from("abc"));
    expect(res.statusCode).toBe(503);
    expect(res.headers["retry-after"]).toBe("8");
    expect(leftovers()).toEqual([]);
  });

  it("falls back to the default Retry-After when stt gave none", async () => {
    stt.mockResolvedValue({ ok: false, busy: true, failure: "timeout" });
    const res = await post(Buffer.from("abc"));
    expect(res.headers["retry-after"]).toBe("15");
  });

  it("answers 502 and removes the file when stt fails", async () => {
    stt.mockResolvedValue({ ok: false, busy: false, failure: "500" });
    const res = await post(Buffer.from("abc"));
    expect(res.statusCode).toBe(502);
    expect(leftovers()).toEqual([]);
  });

  it("removes the file when stt throws", async () => {
    stt.mockRejectedValue(new Error("boom"));
    const res = await post(Buffer.from("abc"));
    expect(res.statusCode).toBe(500);
    expect(leftovers()).toEqual([]);
  });
});

describe("clearStaleUploads", () => {
  it("removes old leftovers and keeps recent ones", async () => {
    mkdirSync(uploadDir(dir), { recursive: true });
    const old = join(uploadDir(dir), "old.flac");
    const fresh = join(uploadDir(dir), "fresh.flac");
    writeFileSync(old, "x");
    writeFileSync(fresh, "x");
    const longAgo = new Date(Date.now() - 7 * 60 * 60_000);
    utimesSync(old, longAgo, longAgo);
    await clearStaleUploads(dir);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });
});
