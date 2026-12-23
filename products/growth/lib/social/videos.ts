import { and, desc, eq, ilike, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { images, posts, videos } from "@/lib/db/schema";
import { randomBytes } from "node:crypto";
import { imagePath } from "@/lib/design/images";
import { newId } from "@/lib/ids";
import { deleteObject, getObject, getObjectStream, putObject } from "@/lib/storage";
import { lengthWords, readMp4, shapeWords, sizeWords, type ReadAt } from "./mp4";
import type { NetworkId, RenditionVideo } from "./networks/types";
import { videoOf } from "./video-limits";

/**
 * Uploaded in parts of 8 MiB straight into Library's object store, never through a file on the box's disk and never
 * held whole in memory; the parts, read in order, are the file. A dropped connection carries on from the parts
 * already there. A video a post that has not gone holds is never deleted.
 */

export type VideoRow = typeof videos.$inferSelect;

export const PART_BYTES = 8 * 1024 * 1024;
/** Threads' 1 GB, the most any network here takes but TikTok and YouTube. */
export const VIDEO_MAX_BYTES = 1_000_000_000;
export const OPEN_UPLOADS_MAX = 4;
export const UPLOAD_DAY_MS = 86_400_000;
export const VIDEO_NAME_MAX = 120;
/** X's and Threads' 1,000 are the most a network takes; each network's own is checked. */
export const VIDEO_ALT_MAX = 1_000;

export const VIDEO_REFUSE = {
  notMp4: "Choose an MP4 file: other kinds of video are not taken. Export it as MP4 (H.264) first.",
  size: (bytes: number) => `That video is ${sizeWords(bytes)}; the largest the library takes is ${sizeWords(VIDEO_MAX_BYTES)}. Use a smaller file.`,
  empty: "That file is empty.",
  open: `You have ${OPEN_UPLOADS_MAX} videos uploading already: finish or stop one first.`,
  notFound: "That video is not in the library.",
  notYours: "Only the person who started this upload can carry it on.",
  gone: "This upload is over: choose the video again to start it anew.",
  part: (n: number, parts: number) => `There is no part ${n} of this upload: it has parts 0 to ${parts - 1}.`,
  partSize: (n: number, want: number, got: number) => `Part ${n} should be ${want} bytes; ${got} arrived. Send it again.`,
  missing: (n: number) => `${n === 1 ? "One part has" : `${n} parts have`} not arrived yet: carry on uploading.`,
  ready: "This video is uploaded already.",
  checking: "This video is being read for what it is: wait a moment.",
  inUse: (names: readonly string[]) =>
    names.length === 1
      ? `${namesList(names)} still needs this video: it has not gone everywhere yet. Take the video off it, or delete the video once it has gone.`
      : `${namesList(names)} still need this video: they have not gone everywhere yet. Take the video off them, or delete the video once they have gone.`,
  postChanged: "Someone changed this post a moment ago. Look at it again.",
  name: `A video's name is at most ${VIDEO_NAME_MAX} characters.`,
  alt: `A video's alt text is at most ${VIDEO_ALT_MAX.toLocaleString("en-GB")} characters.`,
  cover: "That picture is not in the image library.",
  coverAt: "Give the cover's time within the video, in milliseconds.",
} as const;

function namesList(names: readonly string[]): string {
  const shown = names.slice(0, 3).map((n) => `"${n}"`);
  if (names.length > 3) return `${shown.join(", ")} and ${names.length - 3} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : (shown[0] ?? "");
}

export const VIDEO_SAID = {
  keepsReleased: (names: readonly string[]) =>
    names.length === 1
      ? `${namesList(names)} is scheduled and keeps the cover and alt text it was released with. To send the new ones, take it off the schedule and schedule it again.`
      : `${namesList(names)} are scheduled and keep the cover and alt text they were released with. To send the new ones, take each off the schedule and schedule it again.`,
} as const;

/** Each keeps what was released, frozen in its renditions. Alt text is compared only where the network takes it. */
export async function postsKeepingEarlier(dbx: DbOrTx, v: Pick<VideoRow, "id" | "coverImageId" | "coverAtMs" | "alt">): Promise<Array<{ id: string; name: string }>> {
  const rows = await dbx.select({ id: posts.id, name: posts.name, frozen: posts.frozen }).from(posts).where(and(sql`${posts.video}->>'video_id' = ${v.id}`, eq(posts.state, "scheduled"))).orderBy(posts.name);
  const earlier = (r: { network: NetworkId; video?: RenditionVideo | null } | null) =>
    !!r?.video && r.video.videoId === v.id && (r.video.coverImageId !== v.coverImageId || r.video.coverAtMs !== v.coverAtMs || ((videoOf(r.network, null)?.alt ?? null) !== null && r.video.alt !== v.alt));
  return rows.filter((p) => Object.values((p.frozen ?? {}) as Record<string, { network: NetworkId; video?: RenditionVideo | null } | null>).some(earlier)).map((p) => ({ id: p.id, name: p.name }));
}

/** An older upload's fixed name. */
export const partKey = (id: string, n: number) => `videos/${id}/${n}`;
/** The object its row names, else an older upload's fixed name. */
export const keyOfPart = (v: Pick<VideoRow, "id" | "partKeys">, n: number): string => v.partKeys[n] || partKey(v.id, n);

export interface VideoView {
  id: string;
  name: string;
  state: VideoRow["state"];
  bytes: number;
  parts: number;
  partBytes: number;
  received: number[];
  durationMs: number | null;
  width: number | null;
  height: number | null;
  frameRate: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  faststart: boolean | null;
  coverImageId: string | null;
  coverAtMs: number | null;
  /** The cover's address in the image library, or null. */
  cover: string | null;
  alt: string;
  facts: string;
  createdAt: Date;
  createdBy: string | null;
}

export function factsOf(v: Pick<VideoRow, "state" | "durationMs" | "width" | "height" | "bytes" | "audioCodec" | "videoCodec">): string {
  // A whole video always has its length and size (readMp4 refuses one without).
  if (v.state !== "ready" || v.durationMs === null || v.width === null || v.height === null) return `${sizeWords(v.bytes)}, uploading`;
  const codec = v.videoCodec === "hvc1" || v.videoCodec === "hev1" ? "MP4 (HEVC)" : "MP4";
  return `${lengthWords(v.durationMs)}, ${v.width} by ${v.height} (${shapeWords(v.width, v.height)}), ${sizeWords(v.bytes)}, ${codec}, ${v.audioCodec ? "with sound" : "no sound"}`;
}

export function viewOfVideo(row: VideoRow, coverName: string | null): VideoView {
  return {
    id: row.id,
    name: row.name,
    state: row.state,
    bytes: row.bytes,
    parts: row.parts,
    partBytes: row.partBytes,
    received: [...row.received].sort((a, b) => a - b),
    durationMs: row.durationMs,
    width: row.width,
    height: row.height,
    frameRate: row.frameRate === null ? null : Number(row.frameRate),
    videoCodec: row.videoCodec,
    audioCodec: row.audioCodec,
    faststart: row.faststart,
    coverImageId: row.coverImageId,
    coverAtMs: row.coverAtMs,
    cover: coverName ? imagePath(coverName) : null,
    alt: row.alt,
    facts: factsOf(row),
    createdAt: row.createdAt,
    createdBy: row.createdBy,
  };
}

async function coverNames(dbx: DbOrTx, rows: readonly VideoRow[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.map((r) => r.coverImageId).filter((x): x is string => !!x))];
  if (!ids.length) return new Map();
  return new Map((await dbx.select({ id: images.id, name: images.name }).from(images).where(inArray(images.id, ids))).map((i) => [i.id, i.name]));
}

export async function videoRow(dbx: DbOrTx, id: string): Promise<VideoRow | null> {
  const [row] = await dbx.select().from(videos).where(eq(videos.id, id)).limit(1);
  return row ?? null;
}

export async function getVideo(dbx: DbOrTx, id: string): Promise<VideoView | null> {
  const row = await videoRow(dbx, id);
  if (!row) return null;
  return viewOfVideo(row, (await coverNames(dbx, [row])).get(row.coverImageId ?? "") ?? null);
}

export async function getVideos(dbx: DbOrTx, ids: readonly string[]): Promise<Map<string, VideoView>> {
  if (!ids.length) return new Map();
  const rows = await dbx.select().from(videos).where(inArray(videos.id, [...new Set(ids)]));
  const covers = await coverNames(dbx, rows);
  return new Map(rows.map((r) => [r.id, viewOfVideo(r, covers.get(r.coverImageId ?? "") ?? null)]));
}

export async function listVideos(dbx: DbOrTx, f: { q?: string; after?: string | null; limit?: number } = {}): Promise<{ rows: VideoView[]; next: string | null }> {
  const limit = Math.max(1, Math.min(f.limit ?? 48, 100));
  const where: SQL[] = [eq(videos.state, "ready")];
  if (f.q?.trim()) where.push(ilike(videos.name, `%${f.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`));
  if (f.after) {
    const [iso, id] = Buffer.from(f.after, "base64url").toString("utf8").split("|");
    if (iso && id && !Number.isNaN(Date.parse(iso))) where.push(or(lt(videos.createdAt, new Date(iso)), and(eq(videos.createdAt, new Date(iso)), lt(videos.id, id)))!);
  }
  const rows = await dbx.select().from(videos).where(and(...where)).orderBy(desc(videos.createdAt), desc(videos.id)).limit(limit + 1);
  const page = rows.slice(0, limit);
  const covers = await coverNames(dbx, page);
  const last = page.at(-1);
  return { rows: page.map((r) => viewOfVideo(r, covers.get(r.coverImageId ?? "") ?? null)), next: rows.length > limit && last ? Buffer.from(`${last.createdAt.toISOString()}|${last.id}`).toString("base64url") : null };
}

export async function openUploadsOf(dbx: DbOrTx, by: User, now: Date = new Date()): Promise<VideoView[]> {
  const rows = await dbx.select().from(videos).where(and(eq(videos.state, "uploading"), eq(videos.createdBy, by.id), sql`${videos.expiresAt} > ${now.toISOString()}::timestamptz`)).orderBy(desc(videos.createdAt));
  return rows.map((r) => viewOfVideo(r, null));
}

const cleanName = (raw: unknown) => (typeof raw === "string" ? raw : "").replace(/\.mp4$/i, "").replace(/\s+/g, " ").trim();

/**
 * The same name and size within the day finds the upload this person started. `received` says which parts are there
 * already.
 */
export async function openUpload(db: Db, by: User, input: { name?: unknown; bytes?: unknown; mime?: unknown }, now: Date = new Date(), opts: { resume?: boolean } = {}): Promise<Refused | { video: VideoRow; resumed: boolean }> {
  const name = cleanName(input.name).slice(0, VIDEO_NAME_MAX);
  const bytes = typeof input.bytes === "number" ? input.bytes : Number(input.bytes);
  const mime = typeof input.mime === "string" ? input.mime.toLowerCase() : "";
  if (mime !== "video/mp4" && !(mime === "" && /\.mp4$/i.test(String(input.name ?? "")))) return { error: VIDEO_REFUSE.notMp4 };
  if (!Number.isInteger(bytes) || bytes <= 0) return { error: VIDEO_REFUSE.empty };
  if (bytes > VIDEO_MAX_BYTES) return { error: VIDEO_REFUSE.size(bytes) };
  const live = sql`${videos.expiresAt} > ${now.toISOString()}::timestamptz`;
  if (opts.resume !== false) {
    const [same] = await db.select().from(videos).where(and(eq(videos.state, "uploading"), eq(videos.createdBy, by.id), eq(videos.name, name || "Video"), eq(videos.bytes, bytes), live)).limit(1);
    if (same) return { video: same, resumed: true };
  }
  const [{ n }] = (await db.select({ n: sql<number>`count(*)::int` }).from(videos).where(and(eq(videos.state, "uploading"), eq(videos.createdBy, by.id), live))) as [{ n: number }];
  if (n >= OPEN_UPLOADS_MAX) return { error: VIDEO_REFUSE.open };
  const [video] = await db
    .insert(videos)
    .values({ id: newId("vid"), name: name || "Video", bytes, partBytes: PART_BYTES, parts: Math.ceil(bytes / PART_BYTES), expiresAt: new Date(now.getTime() + UPLOAD_DAY_MS), createdBy: by.id, createdAt: now, updatedAt: now })
    .returning();
  return { video: video!, resumed: false };
}

/** The remainder for the last. */
export const partSize = (v: Pick<VideoRow, "bytes" | "partBytes" | "parts">, n: number) => (n === v.parts - 1 ? v.bytes - v.partBytes * (v.parts - 1) : v.partBytes);

function openRefusal(v: VideoRow | null | undefined, by: User, now: Date): Refused | null {
  if (!v || v.state === "removing") return { error: VIDEO_REFUSE.notFound };
  if (v.state === "checking") return { error: VIDEO_REFUSE.checking };
  if (v.state !== "uploading") return { error: VIDEO_REFUSE.ready };
  if (v.createdBy !== by.id) return { error: VIDEO_REFUSE.notYours };
  if (!v.expiresAt || v.expiresAt.getTime() <= now.getTime()) return { error: VIDEO_REFUSE.gone };
  return null;
}

async function openFor(db: DbOrTx, by: User, id: string, now: Date): Promise<Refused | VideoRow> {
  const v = await videoRow(db, id);
  return openRefusal(v, by, now) ?? v!;
}

/**
 * Written to the store with no database connection held (a slow upload must never hold the pool pages need), then
 * recorded in a short transaction. Every object is named on its row before it is written (`stray_keys`), so a part
 * whose upload was stopped or swept is deleted with the video. Objects are never overwritten, so the finish never
 * sees a byte change.
 */
export async function putPart(db: Db, by: User, id: string, n: number, body: Uint8Array, now: Date = new Date()): Promise<Refused | { received: number; parts: number }> {
  const v = await openFor(db, by, id, now);
  if ("error" in v) return v;
  if (!Number.isInteger(n) || n < 0 || n >= v.parts) return { error: VIDEO_REFUSE.part(n, v.parts) };
  const want = partSize(v, n);
  if (body.length !== want) return { error: VIDEO_REFUSE.partSize(n, want, body.length) };
  const key = `videos/${id}/${n}-${randomBytes(8).toString("hex")}`;
  const named = await db.update(videos).set({ strayKeys: sql`${videos.strayKeys} || ARRAY[${key}]::text[]` }).where(and(eq(videos.id, id), eq(videos.state, "uploading"))).returning({ id: videos.id });
  const movedOn = async (): Promise<Refused> => {
    const r = await openFor(db, by, id, now);
    return "error" in r ? r : { error: VIDEO_REFUSE.gone };
  };
  if (!named.length) return movedOn();
  const forget = async (k: string) => {
    await deleteObject(k);
    await db.update(videos).set({ strayKeys: sql`array_remove(${videos.strayKeys}, ${k}::text)` }).where(eq(videos.id, id));
  };
  try {
    await putObject(key, Buffer.from(body.buffer, body.byteOffset, body.byteLength));
  } catch (err) {
    await forget(key).catch(() => {});
    throw err;
  }
  const done = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(videos).where(eq(videos.id, id)).for("update").limit(1);
    if (!row || row.state !== "uploading") return null;
    const old = row.partKeys[n] || (row.received.includes(n) ? partKey(id, n) : null);
    const [after] = await tx
      .update(videos)
      .set({
        partKeys: sql`(SELECT array_agg(CASE WHEN i = ${n + 1} THEN ${key}::text ELSE ${videos.partKeys}[i] END ORDER BY i) FROM generate_series(1, ${row.parts}::integer) AS i)`,
        received: sql`(SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}'::integer[]) FROM unnest(${videos.received} || ARRAY[${n}]::integer[]) AS x)`,
        strayKeys: sql`array_remove(${videos.strayKeys}, ${key}::text) || ${old ? sql`ARRAY[${old}]::text[]` : sql`'{}'::text[]`}`,
        updatedAt: now,
      })
      .where(eq(videos.id, id))
      .returning({ received: videos.received });
    return { old, received: after!.received.length };
  });
  // Finished, stopped or swept while it was written: it is no part of the video.
  if (!done) {
    await forget(key).catch(() => {});
    return movedOn();
  }
  if (done.old) await forget(done.old).catch(() => {});
  return { received: done.received, parts: v.parts };
}

/** Each part is fetched whole once (8 MiB at most held). */
export function partsReader(v: Pick<VideoRow, "id" | "bytes" | "partBytes" | "partKeys">): ReadAt {
  let held: { n: number; bytes: Buffer } | null = null;
  const part = async (n: number) => {
    if (held?.n !== n) held = { n, bytes: await getObject(keyOfPart(v, n)) };
    return held.bytes;
  };
  return async (offset, length) => {
    const end = Math.min(v.bytes, offset + length);
    if (offset >= end) return new Uint8Array(0);
    const out = new Uint8Array(end - offset);
    let at = offset;
    while (at < end) {
      const n = Math.floor(at / v.partBytes);
      const p = await part(n);
      const from = at - n * v.partBytes;
      const take = Math.min(p.length - from, end - at);
      if (take <= 0) break;
      out.set(p.subarray(from, from + take), at - offset);
      at += take;
    }
    return at === end ? out : out.subarray(0, at - offset);
  };
}

/** `end` is inclusive. */
export function videoStream(v: Pick<VideoRow, "id" | "bytes" | "partBytes" | "parts" | "partKeys">, start = 0, end = v.bytes - 1): ReadableStream<Uint8Array> {
  let n = Math.floor(start / v.partBytes);
  let skip = start - n * v.partBytes;
  let left = end - start + 1;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        if (left <= 0) {
          await reader?.cancel().catch(() => {});
          return controller.close();
        }
        if (!reader) {
          if (n >= v.parts) return controller.close();
          reader = getObjectStream(keyOfPart(v, n)).getReader();
        }
        const { done, value } = await reader.read();
        if (done) {
          reader = null;
          n += 1;
          continue;
        }
        let chunk = value;
        if (skip > 0) {
          if (chunk.length <= skip) {
            skip -= chunk.length;
            continue;
          }
          chunk = chunk.subarray(skip);
          skip = 0;
        }
        if (chunk.length > left) chunk = chunk.subarray(0, left);
        left -= chunk.length;
        return controller.enqueue(chunk);
      }
    },
    async cancel(reason) {
      await reader?.cancel(reason).catch(() => {});
    },
  });
}

/**
 * The row, marked 'removing', stays until every part is gone, so one the store did not delete is tried again by the
 * daily sweep.
 */
async function removeVideo(db: Db, v: Pick<VideoRow, "id" | "parts" | "partKeys" | "strayKeys">): Promise<boolean> {
  let whole = true;
  // Its parts, and those written that are not a part.
  const keys = new Set([...Array.from({ length: v.parts }, (_, n) => keyOfPart(v, n)), ...v.strayKeys]);
  for (const key of keys) {
    try {
      await deleteObject(key);
    } catch {
      whole = false;
    }
  }
  if (whole) await db.delete(videos).where(and(eq(videos.id, v.id), eq(videos.state, "removing")));
  return whole;
}

/** No part is recorded after; one written meanwhile deletes itself. */
async function takeUpload(db: Db, id: string, to: "checking" | "removing", ok: (v: VideoRow) => Refused | null, now: Date): Promise<Refused | VideoRow> {
  return db.transaction(async (tx) => {
    const [v] = await tx.select().from(videos).where(eq(videos.id, id)).for("update").limit(1);
    if (!v) return { error: VIDEO_REFUSE.notFound };
    const refused = ok(v);
    if (refused) return refused;
    const [moved] = await tx.update(videos).set({ state: to, updatedAt: now }).where(eq(videos.id, id)).returning();
    return moved!;
  });
}

/**
 * One no network could take is refused, and its parts and row are gone. While it is read it is 'checking', so no part
 * can be sent again under the read; a read that fails on the way leaves it uploading.
 */
export async function finishUpload(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | VideoRow> {
  const v = await takeUpload(db, id, "checking", (row) => openRefusal(row, by, now) ?? (row.parts - new Set(row.received).size > 0 ? { error: VIDEO_REFUSE.missing(row.parts - new Set(row.received).size) } : null), now);
  if ("error" in v) return v;
  let read: Awaited<ReturnType<typeof readMp4>>;
  try {
    read = await readMp4(v.bytes, partsReader(v));
  } catch (err) {
    await db.update(videos).set({ state: "uploading" }).where(and(eq(videos.id, id), eq(videos.state, "checking")));
    throw err;
  }
  if (!read.ok) {
    await db.update(videos).set({ state: "removing" }).where(eq(videos.id, id));
    await removeVideo(db, v);
    return { error: read.why };
  }
  const f = read.facts;
  const [row] = await db.transaction(async (tx) => {
    const done = await tx
      .update(videos)
      .set({ state: "ready", expiresAt: null, durationMs: f.durationMs, width: f.width, height: f.height, frameRate: f.frameRate, videoCodec: f.videoCodec, audioCodec: f.audioCodec, faststart: f.faststart, updatedAt: now })
      .where(and(eq(videos.id, id), eq(videos.state, "checking")))
      .returning();
    if (done[0]) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "video.uploaded", targetType: "video", targetId: id, meta: { seconds: Math.round(f.durationMs / 1000), megabytes: Math.round(v.bytes / 1e6) } });
    return done;
  });
  return row ?? { error: VIDEO_REFUSE.ready };
}

/** A part still being written deletes itself when it lands. */
export async function stopUpload(db: Db, by: User, id: string): Promise<Refused | { id: string }> {
  const v = await takeUpload(db, id, "removing", (row) => (row.state !== "uploading" ? { error: VIDEO_REFUSE.notFound } : row.createdBy !== by.id ? { error: VIDEO_REFUSE.notYours } : null), new Date());
  if ("error" in v) return v;
  await removeVideo(db, v);
  return { id };
}

export interface VideoChange {
  name?: unknown;
  alt?: unknown;
  cover?: { imageId: unknown; atMs?: unknown } | null;
}

async function readVideoChange(dbx: DbOrTx, v: VideoRow, input: VideoChange): Promise<Refused | Partial<typeof videos.$inferInsert>> {
  const set: Partial<typeof videos.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = cleanName(input.name);
    if (name.length > VIDEO_NAME_MAX) return { error: VIDEO_REFUSE.name };
    if (name && name !== v.name) set.name = name;
  }
  if (input.alt !== undefined) {
    const alt = (typeof input.alt === "string" ? input.alt : "").trim();
    if (alt.length > VIDEO_ALT_MAX) return { error: VIDEO_REFUSE.alt };
    if (alt !== v.alt) set.alt = alt;
  }
  if (input.cover !== undefined) {
    const imageId = input.cover === null ? null : typeof input.cover.imageId === "string" ? input.cover.imageId : "";
    const at = input.cover === null || input.cover.atMs === undefined || input.cover.atMs === null ? null : Number(input.cover.atMs);
    if (imageId !== null) {
      const [img] = imageId ? await dbx.select({ id: images.id }).from(images).where(eq(images.id, imageId)).limit(1) : [];
      if (!img) return { error: VIDEO_REFUSE.cover };
      if (at !== null && (!Number.isInteger(at) || at < 0 || at > (v.durationMs ?? 0))) return { error: VIDEO_REFUSE.coverAt };
    }
    if (imageId !== v.coverImageId || at !== v.coverAtMs) Object.assign(set, { coverImageId: imageId, coverAtMs: at });
  }
  return set;
}

/** Why a change to a video would be refused, checked before a post's Save writes anything; null when it would not. */
export async function videoChangeRefusal(dbx: DbOrTx, id: string, input: VideoChange): Promise<string | null> {
  const v = await videoRow(dbx, id);
  if (!v || v.state !== "ready") return VIDEO_REFUSE.notFound;
  const set = await readVideoChange(dbx, v, input);
  return "error" in set ? set.error : null;
}

export type VideoChanged = VideoView & {
  /** Null otherwise. */
  said: string | null;
  postVersion?: number;
};

/**
 * Changing the cover or the alt text gives each draft and waiting post that carries the video a new version, so a
 * release bound to what a person read is refused. A scheduled one keeps what was released and is never taken off the
 * schedule. From a post's Save (`opts.post`), that post must be the version the person read.
 */
export async function updateVideo(db: Db, by: User, id: string, input: VideoChange, now: Date = new Date(), opts: { post?: { id: string; version: number } } = {}): Promise<Refused | VideoChanged> {
  const v = await videoRow(db, id);
  if (!v || v.state !== "ready") return { error: VIDEO_REFUSE.notFound };
  const set = await readVideoChange(db, v, input);
  if ("error" in set) return set;
  if (!Object.keys(set).length) return { ...(await getVideo(db, id))!, said: null };
  const goes = set.alt !== undefined || set.coverImageId !== undefined || set.coverAtMs !== undefined;
  const done = await db.transaction(async (tx): Promise<Refused | { said: string | null; postVersion?: number }> => {
    if (opts.post) {
      const [own] = await tx.select({ version: posts.version }).from(posts).where(eq(posts.id, opts.post.id)).for("update").limit(1);
      if (!own || own.version !== opts.post.version) return { error: VIDEO_REFUSE.postChanged };
    }
    await tx.update(videos).set({ ...set, updatedAt: now }).where(eq(videos.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "video.changed", targetType: "video", targetId: id, meta: { name: set.name !== undefined, alt: set.alt !== undefined, cover: set.coverImageId !== undefined } });
    if (!goes) return { said: null };
    const carrying = sql`${posts.video}->>'video_id' = ${id}`;
    const bumped = await tx
      .update(posts)
      .set({ version: sql`${posts.version} + 1`, updatedBy: by.id, updatedAt: now })
      .where(and(carrying, inArray(posts.state, ["draft", "waiting"])))
      .returning({ id: posts.id, version: posts.version });
    // A scheduled post keeps exactly what was released.
    const [after] = await tx.select().from(videos).where(eq(videos.id, id)).limit(1);
    const kept = await postsKeepingEarlier(tx, after!);
    const own = opts.post ? bumped.find((p) => p.id === opts.post!.id) : undefined;
    return { said: kept.length ? VIDEO_SAID.keepsReleased(kept.map((p) => p.name)) : null, ...(own ? { postVersion: own.version } : {}) };
  });
  if ("error" in done) return done;
  return { ...(await getVideo(db, id))!, ...done };
}

/**
 * Also one that went somewhere while a line of it still needs the file: waiting to be posted by hand, or offered
 * Publish again.
 */
export async function postsHolding(dbx: DbOrTx, id: string): Promise<Array<{ id: string; name: string }>> {
  const lineNeeds = sql`EXISTS (SELECT 1 FROM post_targets t WHERE t.post_id = ${posts.id} AND t.state IN ('queued', 'publishing', 'by_hand', 'failed'))`;
  return dbx
    .select({ id: posts.id, name: posts.name })
    .from(posts)
    .where(and(sql`${posts.video}->>'video_id' = ${id}`, or(inArray(posts.state, ["draft", "waiting", "scheduled", "publishing", "failed"]), lineNeeds)))
    .orderBy(posts.name);
}

/** Unless a post still needs it. */
export async function deleteVideo(db: Db, by: User, id: string): Promise<Refused | { id: string }> {
  const v = await videoRow(db, id);
  if (!v || v.state !== "ready") return { error: VIDEO_REFUSE.notFound };
  const held = await postsHolding(db, id);
  if (held.length) return { error: VIDEO_REFUSE.inUse(held.map((p) => p.name)) };
  await db.transaction(async (tx) => {
    await tx.update(videos).set({ state: "removing", updatedAt: new Date() }).where(eq(videos.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "video.deleted", targetType: "video", targetId: id });
  });
  await removeVideo(db, v);
  return { id };
}

/** Tried again the next day where the store did not delete a part. */
export async function sweepVideoUploads(db: Db, now: Date): Promise<number> {
  const taken = await db.transaction(async (tx) => {
    const old = await tx.select({ id: videos.id }).from(videos).where(and(inArray(videos.state, ["uploading", "checking"]), lt(videos.expiresAt, now))).for("update");
    if (!old.length) return 0;
    await tx.update(videos).set({ state: "removing", updatedAt: now }).where(inArray(videos.id, old.map((v) => v.id)));
    return old.length;
  });
  for (const v of await db.select().from(videos).where(eq(videos.state, "removing"))) await removeVideo(db, v);
  return taken;
}
