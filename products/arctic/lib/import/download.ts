import "server-only";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { readdir, readFile, rm, stat } from "node:fs/promises";
import type { IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { hostIsPublic, outboundSafeLookup } from "@codefox/shared/net/outbound.ts";

/** A failure of getting the recording itself. The message is for the person; `retryable` says whether trying again can help. */
export class ImportFetchError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable = false) {
    super(message);
    this.name = "ImportFetchError";
    this.retryable = retryable;
  }
}

export interface DownloadResult {
  path: string;
  bytes: number;
  title?: string;
  createdAt?: string;
  durationSec?: number;
  mimeType?: string;
}

export interface HostedInfo {
  id: string;
  title: string;
  url: string;
  createdAt?: string;
  durationSec?: number;
}

const MAX_REDIRECTS = 5;
const HEADERS_TIMEOUT_MS = 30_000;
const IDLE_TIMEOUT_MS = 60_000;

function sizeWords(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

const tooLarge = (maxBytes: number) => new ImportFetchError(`This file is larger than ${sizeWords(maxBytes)}.`);

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
}

/** Write a web stream to a file, refusing more than `maxBytes`. The partial file never outlives a failure. */
export async function saveStream(
  body: ReadableStream<Uint8Array>,
  destPath: string,
  opts: { maxBytes: number; signal?: AbortSignal },
): Promise<number> {
  let bytes = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      bytes += chunk.length;
      if (bytes > opts.maxBytes) cb(tooLarge(opts.maxBytes));
      else cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(body as never), counter, createWriteStream(destPath), { signal: opts.signal });
  } catch (err) {
    await rm(destPath, { force: true }).catch(() => {});
    throw err;
  }
  return bytes;
}

// ---- direct links ---------------------------------------------------------

export interface DirectResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Readable;
}
export type DirectTransport = (url: URL, opts: { signal?: AbortSignal }) => Promise<DirectResponse>;

/** Node https dialled through the SSRF guard's lookup: the socket only ever gets addresses the guard vetted. */
const guardedTransport: DirectTransport = (url, { signal }) =>
  new Promise((resolve, reject) => {
    const req = httpsRequest(
      url,
      {
        method: "GET",
        lookup: outboundSafeLookup() as never,
        headers: { "user-agent": "Arctic-Import/1", accept: "*/*", "accept-encoding": "identity" },
        signal,
      },
      (res) => {
        clearTimeout(headerTimer);
        res.setTimeout(IDLE_TIMEOUT_MS, () => res.destroy(new Error("The download stalled.")));
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res });
      },
    );
    const headerTimer = setTimeout(() => req.destroy(new Error("No answer from the server.")), HEADERS_TIMEOUT_MS);
    req.on("error", (err) => {
      clearTimeout(headerTimer);
      reject(err);
    });
    req.end();
  });

let transport: DirectTransport = guardedTransport;
/** Tests only: replace the socket layer, never the guard in front of it. */
export function setDirectTransportForTests(t: DirectTransport | null): void {
  transport = t ?? guardedTransport;
}

function header(h: IncomingHttpHeaders, name: string): string | undefined {
  const v = h[name];
  return Array.isArray(v) ? v[0] : v;
}

/** The name the server gave the file: Content-Disposition, else the URL's last path segment (extension kept). */
export function directTitle(contentDisposition: string | undefined, url: URL): string | undefined {
  if (contentDisposition) {
    const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i.exec(contentDisposition);
    if (star?.[1]) {
      try {
        return decodeURIComponent(star[1].trim());
      } catch {
        /* fall through */
      }
    }
    const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(contentDisposition);
    const name = (plain?.[1] ?? plain?.[2])?.trim();
    if (name) return name;
  }
  const last = url.pathname.split("/").filter(Boolean).pop();
  if (!last) return undefined;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function lastModifiedIso(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

function statusError(status: number): ImportFetchError {
  if (status === 429 || status >= 500) return new ImportFetchError("The server holding this file is busy. Try again shortly.", true);
  if (status === 401 || status === 403) return new ImportFetchError("That link needs a sign-in, so it cannot be imported. Upload the file instead.");
  if (status === 404 || status === 410) return new ImportFetchError("That link no longer leads to a file.");
  return new ImportFetchError(`That link could not be downloaded (${status}).`);
}

function networkError(err: unknown): ImportFetchError {
  const msg = err instanceof Error ? err.message : "";
  if (/blocked private host|unresolved host/i.test(msg)) return new ImportFetchError("That address cannot be imported from.");
  console.error("[import] direct download failed:", msg);
  return new ImportFetchError("The download could not reach that server.", true);
}

export async function downloadDirect(
  url: string,
  destDir: string,
  opts: { maxBytes: number; signal?: AbortSignal },
): Promise<DownloadResult> {
  let current: URL;
  try {
    current = new URL(url);
  } catch {
    throw new ImportFetchError("That does not look like a link.");
  }
  for (let hop = 0; ; hop++) {
    if (opts.signal?.aborted) throw abortReason(opts.signal);
    if (current.protocol !== "https:") throw new ImportFetchError("Use an https link.");
    if (!(await hostIsPublic(current.hostname))) throw new ImportFetchError("That address cannot be imported from.");

    let res: DirectResponse;
    try {
      res = await transport(current, { signal: opts.signal });
    } catch (err) {
      if (opts.signal?.aborted) throw abortReason(opts.signal);
      throw networkError(err);
    }

    if (res.status >= 300 && res.status < 400 && header(res.headers, "location")) {
      res.body.destroy();
      if (hop >= MAX_REDIRECTS) throw new ImportFetchError("That link redirects too many times.");
      try {
        current = new URL(header(res.headers, "location")!, current);
      } catch {
        throw new ImportFetchError("That link redirects somewhere that is not a link.");
      }
      continue;
    }
    if (res.status < 200 || res.status >= 300) {
      res.body.destroy();
      throw statusError(res.status);
    }

    const contentType = (header(res.headers, "content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (contentType === "text/html" || contentType === "application/xhtml+xml") {
      res.body.destroy();
      throw new ImportFetchError("That link opens a web page, not an audio or video file.");
    }
    // Servers label media loosely: Ogg and MP4 audio often arrive as application/*, and a file host as octet-stream.
    if (
      contentType &&
      !/^(audio|video)\//.test(contentType) &&
      !["application/octet-stream", "binary/octet-stream", "application/binary", "application/ogg", "application/mp4"].includes(contentType)
    ) {
      res.body.destroy();
      throw new ImportFetchError("That link does not lead to an audio or video file.");
    }
    const declared = Number(header(res.headers, "content-length"));
    if (Number.isFinite(declared) && declared > opts.maxBytes) {
      res.body.destroy();
      throw tooLarge(opts.maxBytes);
    }

    const path = join(destDir, "source.bin");
    let bytes: number;
    try {
      bytes = await saveStream(Readable.toWeb(res.body) as ReadableStream<Uint8Array>, path, opts);
    } catch (err) {
      if (err instanceof ImportFetchError) throw err;
      if (opts.signal?.aborted) throw abortReason(opts.signal);
      throw networkError(err);
    }
    return {
      path,
      bytes,
      title: directTitle(header(res.headers, "content-disposition"), current),
      createdAt: lastModifiedIso(header(res.headers, "last-modified")),
      mimeType: /^(audio|video)\//.test(contentType) ? contentType : undefined,
    };
  }
}

// ---- hosted video (yt-dlp) ------------------------------------------------

export interface YtDlpRun {
  code: number | null;
  stdout: string;
  stderr: string;
}
export type YtDlpRunner = (args: string[], opts: { signal?: AbortSignal; timeoutMs: number }) => Promise<YtDlpRun>;

const INSPECT_TIMEOUT_MS = 60_000;
const PLAYLIST_TIMEOUT_MS = 120_000;
const DOWNLOAD_TIMEOUT_MS = 3 * 60 * 60_000;
const STDOUT_MAX = 32 * 1024 * 1024;

const defaultRunner: YtDlpRunner = (args, { signal, timeoutMs }) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortReason(signal));
    // A program on the box, not a file of the app: tell the build's tracer not to follow it.
    const child = spawn(/*turbopackIgnore: true*/ process.env.YT_DLP_PATH || "yt-dlp", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => {
      if (stdout.length < STDOUT_MAX) stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr = (stderr + d.toString("utf8")).slice(-4000);
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    const onAbort = () => child.kill("SIGKILL");
    signal?.addEventListener("abort", onAbort, { once: true });
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    child.on("error", (err) => {
      done();
      reject(err);
    });
    child.on("close", (code) => {
      done();
      if (signal?.aborted) return reject(abortReason(signal));
      if (timedOut) return reject(new ImportFetchError("The video site took too long to answer.", true));
      resolve({ code, stdout, stderr });
    });
  });

let runner: YtDlpRunner = defaultRunner;
let availability: Promise<boolean> | null = null;
/** Tests only: replace the process runner (and forget the cached availability). */
export function setYtDlpRunnerForTests(r: YtDlpRunner | null): void {
  runner = r ?? defaultRunner;
  availability = null;
}

/**
 * The extractor allowlist plus the host classification in sources.ts mean the
 * generic extractor never runs, so yt-dlp cannot be pointed at an internal
 * address. The URL is last, after `--`.
 */
const COMMON_ARGS = [
  "--ignore-config",
  "--no-progress",
  "--no-cache-dir",
  "--socket-timeout",
  "30",
  "--retries",
  "3",
  "--js-runtimes",
  "node",
  "--use-extractors",
  "youtube,youtube:tab,vimeo,loom",
];

export function ytDlpArgs(specific: string[], url: string): string[] {
  return [...COMMON_ARGS, ...specific, "--", url];
}

/** yt-dlp's stderr as a message for the person. The raw text goes to the server log only. */
export function mapYtDlpError(stderr: string, maxBytes: number): ImportFetchError {
  const s = stderr;
  if (/Sign in to confirm/i.test(s)) {
    return new ImportFetchError("YouTube asked this server to sign in before it shares the video. Upload the file instead.");
  }
  if (/private video/i.test(s)) return new ImportFetchError("This video is private.");
  if (/larger than max-filesize|File is larger than/i.test(s)) return tooLarge(maxBytes);
  if (/Unsupported URL/i.test(s)) return new ImportFetchError("That link is not a video this server can import.");
  if (/login required|members-only|Join this channel|requires? (a )?(sign|log)[- ]?in/i.test(s)) {
    return new ImportFetchError("This video needs a sign-in, so it cannot be imported. Upload the file instead.");
  }
  if (/video unavailable|has been removed|no longer available|not available|does not exist|was deleted|404/i.test(s) && !/HTTP Error 5\d\d/.test(s)) {
    return new ImportFetchError("This video is unavailable or was removed.");
  }
  if (/HTTP Error 429|Too Many Requests/i.test(s)) {
    return new ImportFetchError("The video site asked this server to slow down. Try again shortly.", true);
  }
  if (/HTTP Error 5\d\d|timed out|timeout|Temporary failure|Connection (reset|refused|aborted)|Network is unreachable|urlopen error|IncompleteRead|Name or service not known/i.test(s)) {
    return new ImportFetchError("The video site could not be reached. Try again shortly.", true);
  }
  return new ImportFetchError("This video could not be downloaded.");
}

async function runYtDlp(specific: string[], url: string, timeoutMs: number, maxBytes: number, signal?: AbortSignal): Promise<string> {
  let out: YtDlpRun;
  try {
    out = await runner(ytDlpArgs(specific, url), { signal, timeoutMs });
  } catch (err) {
    if (err instanceof ImportFetchError) throw err;
    if (signal?.aborted) throw abortReason(signal);
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new ImportFetchError("This server cannot import video links yet.");
    }
    throw err;
  }
  if (out.code !== 0) {
    console.error(`[import] yt-dlp exited ${out.code}: ${out.stderr.trim().slice(-1500)}`);
    throw mapYtDlpError(out.stderr, maxBytes);
  }
  return out.stdout;
}

export function ytDlpAvailable(): Promise<boolean> {
  availability ??= runner(["--version"], { timeoutMs: 15_000 }).then(
    (r) => r.code === 0,
    () => false,
  );
  return availability;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);

function isoOf(j: { timestamp?: unknown; upload_date?: unknown }): string | undefined {
  const ts = num(j.timestamp);
  if (ts) return new Date(ts * 1000).toISOString();
  const d = str(j.upload_date);
  const m = d && /^(\d{4})(\d{2})(\d{2})$/.exec(d);
  return m ? new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, 12)).toISOString() : undefined;
}

function parseJson(text: string): Record<string, unknown> {
  try {
    const v = JSON.parse(text);
    if (v && typeof v === "object") return v as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  console.error("[import] yt-dlp answered with something that is not JSON");
  throw new ImportFetchError("This video could not be read.");
}

function infoOf(j: Record<string, unknown>, fallbackUrl: string): HostedInfo {
  const id = str(j.id) ?? "";
  const url = str(j.webpage_url) ?? str(j.original_url) ?? fallbackUrl;
  return {
    id,
    title: str(j.title) ?? "Imported recording",
    url,
    createdAt: isoOf(j),
    durationSec: num(j.duration),
  };
}

export async function inspectHosted(url: string, opts: { signal?: AbortSignal } = {}): Promise<HostedInfo> {
  const out = await runYtDlp(["--dump-single-json", "--skip-download", "--no-playlist"], url, INSPECT_TIMEOUT_MS, 0, opts.signal);
  return infoOf(parseJson(out), url);
}

export async function listPlaylist(
  url: string,
  opts: { max: number; signal?: AbortSignal },
): Promise<{ title: string; entries: HostedInfo[]; truncated: boolean }> {
  const out = await runYtDlp(
    ["--flat-playlist", "--dump-single-json", "--playlist-end", String(opts.max + 1)],
    url,
    PLAYLIST_TIMEOUT_MS,
    0,
    opts.signal,
  );
  const j = parseJson(out);
  const raw = Array.isArray(j.entries) ? j.entries : [];
  const entries: HostedInfo[] = [];
  for (const e of raw) {
    if (!e || typeof e !== "object") continue;
    const entry = e as Record<string, unknown>;
    const id = str(entry.id);
    const link = str(entry.url);
    const entryUrl = link && /^https:\/\//i.test(link) ? link : id ? `https://www.youtube.com/watch?v=${id}` : undefined;
    if (!id || !entryUrl) continue;
    entries.push({ ...infoOf(entry, entryUrl), id, url: entryUrl });
  }
  return { title: str(j.title) ?? "Playlist", entries: entries.slice(0, opts.max), truncated: entries.length > opts.max };
}

export async function downloadHosted(
  url: string,
  destDir: string,
  opts: { maxBytes: number; signal?: AbortSignal },
): Promise<DownloadResult> {
  await runYtDlp(
    ["-f", "bestaudio/best", "--no-playlist", "--max-filesize", String(opts.maxBytes), "--write-info-json", "-o", join(destDir, "source.%(ext)s")],
    url,
    DOWNLOAD_TIMEOUT_MS,
    opts.maxBytes,
    opts.signal,
  );
  const names = (await readdir(destDir)).filter(
    (n) => n.startsWith("source.") && !/\.(part|ytdl|temp)$/i.test(n) && !n.endsWith(".info.json"),
  );
  let best: { path: string; bytes: number } | null = null;
  for (const n of names) {
    const path = join(destDir, n);
    const bytes = (await stat(path)).size;
    if (!best || bytes > best.bytes) best = { path, bytes };
  }
  if (!best || best.bytes === 0) throw new ImportFetchError("This video could not be downloaded.");
  if (best.bytes > opts.maxBytes) {
    await rm(best.path, { force: true });
    throw tooLarge(opts.maxBytes);
  }
  let meta: Record<string, unknown> = {};
  try {
    meta = JSON.parse(await readFile(join(destDir, "source.info.json"), "utf8"));
  } catch {
    /* the media is what matters; the title falls back to the caller's */
  }
  return { path: best.path, bytes: best.bytes, title: str(meta.title), createdAt: isoOf(meta), durationSec: num(meta.duration) };
}
