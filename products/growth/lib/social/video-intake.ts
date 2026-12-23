import { request as httpsRequest } from "node:https";
import type { IncomingMessage } from "node:http";
import { hostIsPublic, outboundSafeLookup } from "@codefox/shared/net/outbound.ts";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { HEAD } from "@/lib/brand/head";
import { env } from "@/lib/config/env";
import { finishUpload, openUpload, PART_BYTES, putPart, stopUpload, VIDEO_MAX_BYTES, VIDEO_REFUSE, type VideoRow } from "./videos";

/**
 * From an `https` address only a public one (the shared outbound guard, before the socket and at it), no redirect
 * followed, `video/mp4`, a stated length within the library's largest, and never more bytes than it stated.
 */

/**
 * The idle timeout alone let a host sending a byte every 29 seconds hold the tool's call for days. A gigabyte at 10
 * Mbit/s takes 14 minutes.
 */
export const INTAKE_DEADLINE_MS = 20 * 60_000;

export const INTAKE_REFUSE = {
  address: "Give the video's https address.",
  notPublic: "That address cannot be reached from here: it is not a public https address.",
  redirect: "That address sends elsewhere (a redirect): give the video's own address.",
  status: (n: number) => `That address answered ${n}, not the video.`,
  type: (t: string) => `That address gives ${t || "something with no type"}, not an MP4 video (video/mp4).`,
  length: "That address does not say how large the video is, so it cannot be taken. Download it and upload it on the post instead.",
  more: "That address sent more than it said it would: nothing was kept.",
  less: "That address stopped before the whole video arrived: nothing was kept. Try again.",
  slow: `That address did not send the whole video within ${INTAKE_DEADLINE_MS / 60_000} minutes: nothing was kept. Download it and upload it on the post instead.`,
  base64: "Give the video as base64, or a foxden-file:<id> handle.",
  oneWay: "Give the video's bytes (content_base64) or its address (url), not both.",
} as const;

export interface StreamedAnswer {
  status: number;
  headers: Record<string, string>;
  body: AsyncIterable<Uint8Array>;
  close(): void;
}
export type VideoFetch = (url: URL, accept?: string) => Promise<StreamedAnswer>;

const nodeFetch: VideoFetch = (url, accept = "video/mp4") =>
  new Promise((resolve, reject) => {
    const req = httpsRequest(url, { method: "GET", lookup: outboundSafeLookup() as never, headers: { "user-agent": `${HEAD.name} (+${env().BASE_URL})`, accept, "accept-encoding": "identity" }, timeout: 30_000 }, (res: IncomingMessage) => {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
      resolve({ status: res.statusCode ?? 0, headers, body: res as AsyncIterable<Uint8Array>, close: () => res.destroy() });
    });
    req.on("timeout", () => req.destroy(new Error("No answer in time.")));
    req.on("error", reject);
    req.end();
  });

let fetcher: VideoFetch = nodeFetch;
let precheck: (host: string) => Promise<boolean> = (host) => hostIsPublic(host);
let deadlineMs = INTAKE_DEADLINE_MS;

/** The host check stays unless a test names its own. */
export function setVideoFetchForTests(f: VideoFetch | null, opts: { hostCheck?: (host: string) => Promise<boolean>; deadlineMs?: number } = {}): void {
  fetcher = f ?? nodeFetch;
  precheck = opts.hostCheck ?? ((host) => hostIsPublic(host));
  deadlineMs = opts.deadlineMs ?? INTAKE_DEADLINE_MS;
}

export const intakeSeams = () => ({ fetcher, precheck, deadlineMs });

/** Refused (and dropped) when they do not add up. */
async function intoParts(db: Db, by: User, video: VideoRow, chunks: AsyncIterable<Uint8Array>, late: () => boolean): Promise<Refused | null> {
  let n = 0;
  let held: Uint8Array[] = [];
  let heldBytes = 0;
  let total = 0;
  const flush = async (bytes: Uint8Array) => {
    const done = await putPart(db, by, video.id, n, bytes);
    n += 1;
    return "error" in done ? done : null;
  };
  for await (const raw of chunks) {
    if (late()) return { error: INTAKE_REFUSE.slow };
    let chunk = raw;
    total += chunk.length;
    if (total > video.bytes) return { error: INTAKE_REFUSE.more };
    while (chunk.length) {
      const room = PART_BYTES - heldBytes;
      held.push(chunk.subarray(0, room));
      heldBytes += Math.min(room, chunk.length);
      chunk = chunk.subarray(room);
      if (heldBytes === PART_BYTES) {
        const part = Buffer.concat(held);
        held = [];
        heldBytes = 0;
        const refused = await flush(part);
        if (refused) return refused;
      }
    }
  }
  if (total < video.bytes) return { error: INTAKE_REFUSE.less };
  if (heldBytes) {
    const refused = await flush(Buffer.concat(held));
    if (refused) return refused;
  }
  return null;
}

async function intake(db: Db, by: User, name: string, bytes: number, chunks: AsyncIterable<Uint8Array>, now: Date, late: () => boolean = () => false): Promise<Refused | VideoRow> {
  // A tool's upload starts afresh each time: a person's own upload of the same file in the composer is left alone.
  const opened = await openUpload(db, by, { name, bytes, mime: "video/mp4" }, now, { resume: false });
  if ("error" in opened) return opened;
  const refused = await intoParts(db, by, opened.video, chunks, late).catch(() => ({ error: INTAKE_REFUSE.less }));
  if (refused) {
    await stopUpload(db, by, opened.video.id);
    return refused;
  }
  return finishUpload(db, by, opened.video.id, now);
}

export async function uploadVideoBytes(db: Db, by: User, input: { name: string; base64: string }, now: Date = new Date()): Promise<Refused | VideoRow> {
  const b64 = input.base64.replace(/^data:video\/mp4;base64,/, "").replace(/\s+/g, "");
  if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return { error: INTAKE_REFUSE.base64 };
  const bytes = Buffer.from(b64, "base64");
  async function* once() {
    yield new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  return intake(db, by, input.name, bytes.length, once(), now);
}

export async function uploadVideoFromUrl(db: Db, by: User, input: { url: string; name?: string }, now: Date = new Date()): Promise<Refused | VideoRow> {
  let url: URL;
  try {
    url = new URL(input.url.trim());
  } catch {
    return { error: INTAKE_REFUSE.address };
  }
  if (url.protocol !== "https:" || url.username || url.password) return { error: INTAKE_REFUSE.address };
  if (!(await precheck(url.hostname))) return { error: INTAKE_REFUSE.notPublic };
  let answer: StreamedAnswer;
  try {
    answer = await fetcher(url);
  } catch {
    return { error: INTAKE_REFUSE.notPublic };
  }
  // At the deadline the answer is closed, and what arrived is dropped.
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    answer.close();
  }, deadlineMs);
  try {
    if (answer.status >= 300 && answer.status < 400) return { error: INTAKE_REFUSE.redirect };
    if (answer.status !== 200) return { error: INTAKE_REFUSE.status(answer.status) };
    const type = (answer.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    if (type !== "video/mp4") return { error: INTAKE_REFUSE.type(type) };
    const length = Number(answer.headers["content-length"]);
    if (!Number.isInteger(length) || length <= 0) return { error: INTAKE_REFUSE.length };
    if (length > VIDEO_MAX_BYTES) return { error: VIDEO_REFUSE.size(length) };
    const done = await intake(db, by, input.name?.trim() || nameFromPath(url) || "Video", length, answer.body, now, () => late);
    return late && "error" in done ? { error: INTAKE_REFUSE.slow } : done;
  } finally {
    clearTimeout(timer);
    answer.close();
  }
}

/** A malformed escape is left as it came. */
function nameFromPath(url: URL): string {
  const last = url.pathname.split("/").pop() ?? "";
  let name: string;
  try {
    name = decodeURIComponent(last);
  } catch {
    name = last;
  }
  return name.replace(/\.mp4$/i, "");
}
