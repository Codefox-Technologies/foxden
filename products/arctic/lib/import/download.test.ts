import { createServer } from "node:net";
import { mkdtempSync, readFileSync, existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const dl = await import("./download");
const { ImportFetchError } = dl;

const webOf = (...parts: string[]) => Readable.toWeb(Readable.from(parts.map((p) => Buffer.from(p)))) as ReadableStream<Uint8Array>;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "arctic-dl-test-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  dl.setDirectTransportForTests(null);
  dl.setYtDlpRunnerForTests(null);
});
afterAll(() => vi.restoreAllMocks());

describe("saveStream", () => {
  it("writes the stream and counts it", async () => {
    const p = join(dir, "a.bin");
    expect(await dl.saveStream(webOf("hello ", "world"), p, { maxBytes: 100 })).toBe(11);
    expect(readFileSync(p, "utf8")).toBe("hello world");
  });
  it("refuses an overflow and removes the partial file", async () => {
    const p = join(dir, "a.bin");
    const err = await dl.saveStream(webOf("hello ", "world"), p, { maxBytes: 8 }).catch((e) => e);
    expect(err).toBeInstanceOf(ImportFetchError);
    expect(err.message).toBe("This file is larger than 1 MB.");
    expect(err.retryable).toBe(false);
    expect(existsSync(p)).toBe(false);
  });
  it("stops on the signal and removes the file", async () => {
    const p = join(dir, "a.bin");
    const ac = new AbortController();
    const slow = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode("x"));
      },
    });
    const done = dl.saveStream(slow, p, { maxBytes: 100, signal: ac.signal }).catch((e) => e);
    setTimeout(() => ac.abort(), 20);
    expect((await done).name).toBe("AbortError");
    expect(existsSync(p)).toBe(false);
  });
});

describe("downloadDirect guard", () => {
  it("refuses http, loopback, private, link-local and internal names without connecting", async () => {
    const transport = vi.fn();
    dl.setDirectTransportForTests(transport);
    for (const u of [
      "http://example.com/a.mp3",
      "https://127.0.0.1/a.mp3",
      "https://10.0.0.5/a.mp3",
      "https://192.168.1.2/a.mp3",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/a.mp3",
      "https://localhost/a.mp3",
      "https://db.internal/a.mp3",
    ]) {
      const err = await dl.downloadDirect(u, dir, { maxBytes: 1000 }).catch((e) => e);
      expect(err, u).toBeInstanceOf(ImportFetchError);
      expect(err.retryable).toBe(false);
    }
    expect(transport).not.toHaveBeenCalled();
  });

  it("makes no connection to a loopback address on the real transport", async () => {
    let connections = 0;
    const server = createServer((s) => {
      connections++;
      s.destroy();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      await expect(dl.downloadDirect(`https://127.0.0.1:${port}/a.mp3`, dir, { maxBytes: 1000 })).rejects.toBeInstanceOf(ImportFetchError);
    } finally {
      await new Promise((r) => server.close(r));
    }
    expect(connections).toBe(0);
  });

  it("re-vets every redirect hop", async () => {
    const transport = vi.fn(async () => ({ status: 302, headers: { location: "https://169.254.169.254/x" }, body: Readable.from([]) }));
    dl.setDirectTransportForTests(transport);
    // a public IP literal passes the pre-check, the hop to the metadata address must not
    await expect(dl.downloadDirect("https://93.184.216.34/a.mp3", dir, { maxBytes: 1000 })).rejects.toThrow("cannot be imported from");
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("gives up after five redirects", async () => {
    const transport = vi.fn(async () => ({ status: 301, headers: { location: "https://93.184.216.34/next" }, body: Readable.from([]) }));
    dl.setDirectTransportForTests(transport);
    await expect(dl.downloadDirect("https://93.184.216.34/a", dir, { maxBytes: 1000 })).rejects.toThrow("too many times");
    expect(transport).toHaveBeenCalledTimes(6);
  });
});

describe("downloadDirect over an injected transport", () => {
  const ok = (headers: Record<string, string>, ...parts: string[]) => ({ status: 200, headers, body: Readable.from(parts.map((p) => Buffer.from(p))) });
  const URL_ = "https://93.184.216.34/files/Weekly%20sync.m4a";

  it("saves the file with its name, date and type", async () => {
    dl.setDirectTransportForTests(async () =>
      ok({ "content-type": "audio/mp4", "last-modified": "Wed, 21 Oct 2026 07:28:00 GMT", "content-length": "5" }, "abcde"),
    );
    const r = await dl.downloadDirect(URL_, dir, { maxBytes: 100 });
    expect(r).toMatchObject({ path: join(dir, "source.bin"), bytes: 5, title: "Weekly sync.m4a", createdAt: "2026-10-21T07:28:00.000Z", mimeType: "audio/mp4" });
    expect(readFileSync(r.path, "utf8")).toBe("abcde");
  });

  it("follows a redirect to another public host", async () => {
    const seen: string[] = [];
    dl.setDirectTransportForTests(async (u) => {
      seen.push(u.href);
      return seen.length === 1 ? { status: 302, headers: { location: "/other.mp3" }, body: Readable.from([]) } : ok({ "content-type": "application/octet-stream" }, "zz");
    });
    const r = await dl.downloadDirect(URL_, dir, { maxBytes: 100 });
    expect(seen[1]).toBe("https://93.184.216.34/other.mp3");
    expect(r.title).toBe("other.mp3");
  });

  it("refuses a web page", async () => {
    dl.setDirectTransportForTests(async () => ok({ "content-type": "text/html; charset=utf-8" }, "<html>"));
    await expect(dl.downloadDirect(URL_, dir, { maxBytes: 100 })).rejects.toThrow("That link opens a web page, not an audio or video file.");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("accepts no type and refuses other types", async () => {
    dl.setDirectTransportForTests(async () => ok({}, "abc"));
    await expect(dl.downloadDirect(URL_, dir, { maxBytes: 100 })).resolves.toMatchObject({ bytes: 3 });
    dl.setDirectTransportForTests(async () => ok({ "content-type": "application/pdf" }, "abc"));
    await expect(dl.downloadDirect(URL_, dir, { maxBytes: 100 })).rejects.toBeInstanceOf(ImportFetchError);
  });

  it("caps by Content-Length and while streaming", async () => {
    dl.setDirectTransportForTests(async () => ok({ "content-length": "500" }, "x"));
    await expect(dl.downloadDirect(URL_, dir, { maxBytes: 100 })).rejects.toThrow("larger than");
    dl.setDirectTransportForTests(async () => ok({}, "x".repeat(60), "x".repeat(60)));
    await expect(dl.downloadDirect(URL_, dir, { maxBytes: 100 })).rejects.toThrow("larger than");
    expect(existsSync(join(dir, "source.bin"))).toBe(false);
  });

  it("marks 5xx, 429 and network errors retryable and 4xx not", async () => {
    for (const [status, retryable] of [[503, true], [429, true], [404, false], [403, false]] as const) {
      dl.setDirectTransportForTests(async () => ({ status, headers: {}, body: Readable.from([]) }));
      const err = await dl.downloadDirect(URL_, dir, { maxBytes: 100 }).catch((e) => e);
      expect(err.retryable, String(status)).toBe(retryable);
    }
    dl.setDirectTransportForTests(async () => {
      throw new Error("ECONNRESET");
    });
    expect((await dl.downloadDirect(URL_, dir, { maxBytes: 100 }).catch((e) => e)).retryable).toBe(true);
    dl.setDirectTransportForTests(async () => {
      throw new Error("blocked private host x");
    });
    expect((await dl.downloadDirect(URL_, dir, { maxBytes: 100 }).catch((e) => e)).retryable).toBe(false);
  });
});

describe("directTitle", () => {
  const u = new URL("https://x.test/a/My%20Talk.mp3?x=1");
  it("prefers Content-Disposition, then the last path segment", () => {
    expect(dl.directTitle(`attachment; filename="Quarterly.mp4"`, u)).toBe("Quarterly.mp4");
    expect(dl.directTitle(`attachment; filename*=UTF-8''Caf%C3%A9.m4a`, u)).toBe("Café.m4a");
    expect(dl.directTitle(undefined, u)).toBe("My Talk.mp3");
    expect(dl.directTitle(undefined, new URL("https://x.test/"))).toBeUndefined();
  });
});

describe("yt-dlp", () => {
  const run = (code: number | null, stdout = "", stderr = "") => vi.fn(async () => ({ code, stdout, stderr }));
  const URL_ = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

  it("builds the argv: allowlisted extractors, url last after --", () => {
    const a = dl.ytDlpArgs(["--no-playlist"], URL_);
    expect(a.slice(-2)).toEqual(["--", URL_]);
    expect(a).toContain("--ignore-config");
    expect(a.join(" ")).toContain("--use-extractors youtube,youtube:tab,vimeo,loom");
    expect(a.join(" ")).toContain("--js-runtimes node");
  });

  it("inspects one video", async () => {
    const r = run(0, JSON.stringify({ id: "dQw4w9WgXcQ", title: "Talk", timestamp: 1_700_000_000, duration: 61.5, webpage_url: URL_ }));
    dl.setYtDlpRunnerForTests(r);
    expect(await dl.inspectHosted(URL_)).toEqual({ id: "dQw4w9WgXcQ", title: "Talk", url: URL_, createdAt: "2023-11-14T22:13:20.000Z", durationSec: 61.5 });
    const args = (r.mock.calls[0] as unknown as [string[]])[0];
    expect(args).toEqual(expect.arrayContaining(["--dump-single-json", "--skip-download", "--no-playlist"]));
    expect(args.at(-1)).toBe(URL_);
  });

  it("falls back to upload_date", async () => {
    dl.setYtDlpRunnerForTests(run(0, JSON.stringify({ id: "1", title: "T", upload_date: "20260102" })));
    expect((await dl.inspectHosted(URL_)).createdAt).toBe("2026-01-02T12:00:00.000Z");
  });

  it("lists a playlist and says when it was cut", async () => {
    const entries = [1, 2, 3].map((n) => ({ id: `id${n}`, title: `V${n}`, url: `https://www.youtube.com/watch?v=id${n}`, duration: n }));
    const r = run(0, JSON.stringify({ title: "List", entries }));
    dl.setYtDlpRunnerForTests(r);
    const out = await dl.listPlaylist("https://www.youtube.com/playlist?list=PL1", { max: 2 });
    expect(out).toMatchObject({ title: "List", truncated: true });
    expect(out.entries.map((e) => e.id)).toEqual(["id1", "id2"]);
    const args = (r.mock.calls[0] as unknown as [string[]])[0];
    expect(args.join(" ")).toContain("--flat-playlist --dump-single-json --playlist-end 3");
    dl.setYtDlpRunnerForTests(run(0, JSON.stringify({ title: "L", entries: [{ id: "abcdefghijk", title: "x" }] })));
    const small = await dl.listPlaylist("https://www.youtube.com/playlist?list=PL1", { max: 5 });
    expect(small.truncated).toBe(false);
    expect(small.entries[0]!.url).toBe("https://www.youtube.com/watch?v=abcdefghijk");
  });

  it("downloads and reads the info file, ignoring partials", async () => {
    dl.setYtDlpRunnerForTests(
      vi.fn(async (args: string[]) => {
        expect(args.join(" ")).toContain(`-f bestaudio/best --no-playlist --max-filesize 1000 --write-info-json -o ${join(dir, "source.%(ext)s")}`);
        writeFileSync(join(dir, "source.m4a"), "audio-bytes");
        writeFileSync(join(dir, "source.webm.part"), "partial-and-bigger-than-audio");
        writeFileSync(join(dir, "source.info.json"), JSON.stringify({ title: "Title", timestamp: 1_700_000_000, duration: 9 }));
        return { code: 0, stdout: "", stderr: "" };
      }),
    );
    const r = await dl.downloadHosted(URL_, dir, { maxBytes: 1000 });
    expect(r).toMatchObject({ path: join(dir, "source.m4a"), bytes: 11, title: "Title", durationSec: 9, createdAt: "2023-11-14T22:13:20.000Z" });
  });

  it("maps stderr to person-facing errors and logs the raw text, never shows it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const cases: [string, string, boolean][] = [
      ["ERROR: [youtube] x: Sign in to confirm you're not a bot", "YouTube asked this server to sign in before it shares the video. Upload the file instead.", false],
      ["ERROR: [youtube] x: Private video. Sign in if you've been granted access", "This video is private.", false],
      ["ERROR: [youtube] x: Video unavailable", "This video is unavailable or was removed.", false],
      ["ERROR: [youtube] x: This video has been removed by the uploader", "This video is unavailable or was removed.", false],
      ["File is larger than max-filesize (1073741824 bytes > 1000 bytes)", "This file is larger than 1 MB.", false],
      ["ERROR: Unsupported URL: https://example.com/", "That link is not a video this server can import.", false],
      ["ERROR: unable to download: HTTP Error 429: Too Many Requests", "The video site asked this server to slow down. Try again shortly.", true],
      ["ERROR: unable to download video data: HTTP Error 503: Service Unavailable", "The video site could not be reached. Try again shortly.", true],
      ["ERROR: <urlopen error timed out>", "The video site could not be reached. Try again shortly.", true],
      ["Traceback ... weird failure /secret/path", "This video could not be downloaded.", false],
    ];
    for (const [stderr, message, retryable] of cases) {
      dl.setYtDlpRunnerForTests(run(1, "", stderr));
      const err = await dl.inspectHosted(URL_).catch((e) => e);
      expect(err, stderr).toBeInstanceOf(ImportFetchError);
      expect(err.message, stderr).toBe(message);
      expect(err.retryable, stderr).toBe(retryable);
    }
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it("says so when the binary is missing, and caches availability", async () => {
    const enoent = vi.fn(async () => {
      throw Object.assign(new Error("spawn yt-dlp ENOENT"), { code: "ENOENT" });
    });
    dl.setYtDlpRunnerForTests(enoent);
    expect(await dl.ytDlpAvailable()).toBe(false);
    expect(await dl.ytDlpAvailable()).toBe(false);
    expect(enoent).toHaveBeenCalledTimes(1);
    await expect(dl.inspectHosted(URL_)).rejects.toThrow("cannot import video links");
    dl.setYtDlpRunnerForTests(run(0, "2026.11.23\n"));
    expect(await dl.ytDlpAvailable()).toBe(true);
  });
});
