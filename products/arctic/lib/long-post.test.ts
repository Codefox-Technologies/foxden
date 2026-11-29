import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { postAndWait, postFileAndWait } from "./long-post";

let server: Server | null = null;

function serve(handler: Parameters<typeof createServer>[1]): Promise<string> {
  server = createServer(handler);
  return new Promise((resolve) => {
    server!.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`));
  });
}

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

describe("postAndWait", () => {
  it("returns the status, Retry-After and parsed JSON, sending the headers", async () => {
    let seen: string | undefined;
    const origin = await serve((req, res) => {
      seen = req.headers["x-bot-secret"] as string | undefined;
      res.writeHead(503, { "Retry-After": "20", "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "busy" }));
    });
    const answer = await postAndWait(`${origin}/recordings/x/transcribe`, { "X-Bot-Secret": "s" }, 5_000);
    expect(seen).toBe("s");
    expect(answer).toEqual({ status: 503, retryAfter: "20", body: { error: "busy" } });
  });

  it("waits for an answer that comes late", async () => {
    const origin = await serve((_req, res) => {
      setTimeout(() => res.end(JSON.stringify({ duration: 1, segments: [] })), 300);
    });
    const answer = await postAndWait(origin, {}, 5_000);
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ duration: 1, segments: [] });
  });

  it("gives up at the caller's bound", async () => {
    const origin = await serve(() => {});
    await expect(postAndWait(origin, {}, 100)).rejects.toThrow("no answer within");
  });
});

describe("postFileAndWait", () => {
  it("streams the file with its length and type and returns the answer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "long-post-test-"));
    const file = join(dir, "a.flac");
    const payload = Buffer.alloc(300_000, 7);
    writeFileSync(file, payload);
    let got = Buffer.alloc(0);
    let seen: Record<string, string | undefined> = {};
    const origin = await serve((req, res) => {
      seen = { len: req.headers["content-length"], type: req.headers["content-type"], secret: req.headers["x-bot-secret"] as string };
      const parts: Buffer[] = [];
      req.on("data", (c: Buffer) => parts.push(c));
      req.on("end", () => {
        got = Buffer.concat(parts);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ duration: 1, segments: [] }));
      });
    });
    try {
      const answer = await postFileAndWait(`${origin}/transcribe`, { "X-Bot-Secret": "s" }, file, "audio/flac", 5_000);
      expect(answer).toEqual({ status: 200, retryAfter: null, body: { duration: 1, segments: [] } });
      expect(seen).toEqual({ len: "300000", type: "audio/flac", secret: "s" });
      expect(got.equals(payload)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects when the file is missing", async () => {
    await expect(postFileAndWait("http://127.0.0.1:1/x", {}, "/nonexistent/a.flac", "audio/flac", 1_000)).rejects.toThrow();
  });
});
