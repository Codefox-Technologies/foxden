import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, gt, ilike, isNull, ne, or, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { images } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { getObject, putObject } from "@/lib/storage";
import { HEAD } from "@/lib/brand/head";
import { AI_XMP } from "@/lib/studio/ai-mark";
import { pixelArea, type CropArea } from "@/packages/brand/react/crop-state";

/**
 * The bytes are read for what they are, never what the browser or the file's name says; SVG can carry script, so it
 * is refused. Drawn again by sharp, so what is kept carries no metadata (no location, no camera). A WebP becomes a
 * PNG or a JPEG: Outlook and older mail apps do not draw it. The public route serves each under a random name,
 * unauthenticated, as every image in a sent email must be.
 */

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Twice the widest email column's pixels (640). */
export const MAX_IMAGE_WIDTH = 1280;
/** A list's card at twice its pixels. */
export const SMALL_IMAGE_WIDTH = 640;
/** A "decompression bomb" is refused before it is drawn. */
const PIXEL_LIMIT = 80_000_000;
const NAME = /^[0-9a-f]{32}\.(png|jpg|gif)$/;

export const IMAGE_REFUSALS = {
  tooLarge: `That picture is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB. Make it smaller and upload it again.`,
  svg: "SVG pictures cannot go in an email: many mail apps refuse them and they can carry script. Upload a PNG or a JPEG.",
  notImage: `That file is not a picture ${HEAD.name} can use. Upload a PNG, a JPEG, a GIF or a WebP.`,
  unreadable: "That picture could not be read. It may be damaged; save it again and upload it.",
  empty: "That file is empty.",
} as const;

type Kind = "png" | "jpeg" | "gif" | "webp";

/** From their first bytes alone. SVG is told so it can be refused by name. */
export function sniffImage(bytes: Uint8Array): Kind | "svg" | null {
  const at = (i: number, ...values: number[]) => values.every((v, j) => bytes[i + j] === v);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (at(0, 0xff, 0xd8, 0xff)) return "jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return "gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "webp";
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 1024)).replace(/^﻿/, "").trimStart().toLowerCase();
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg")) || head.startsWith("<!doctype svg")) return "svg";
  return null;
}

export type ImageRow = typeof images.$inferSelect;

export const imagePath = (name: string) => `/api/public/images/${name}`;

/** A phone's orientation is baked in. */
async function reencode(bytes: Uint8Array, kind: Kind, mark = false): Promise<{ data: Buffer; ext: "png" | "jpg" | "gif"; width: number; height: number }> {
  const sharp = (await import("sharp")).default;
  const animated = kind === "gif";
  let pipeline = sharp(bytes, { animated, limitInputPixels: PIXEL_LIMIT }).rotate();
  const meta = await sharp(bytes, { animated, limitInputPixels: PIXEL_LIMIT }).metadata();
  if ((meta.width ?? 0) > MAX_IMAGE_WIDTH) pipeline = pipeline.resize({ width: MAX_IMAGE_WIDTH, withoutEnlargement: true });
  const ext: "png" | "jpg" | "gif" = kind === "gif" ? "gif" : kind === "jpeg" || (kind === "webp" && !meta.hasAlpha) ? "jpg" : "png";
  if (ext === "gif") pipeline = pipeline.gif();
  else if (ext === "jpg") pipeline = pipeline.jpeg({ quality: 85, mozjpeg: true });
  else pipeline = pipeline.png({ compressionLevel: 9 });
  // withMetadata() is never called, so EXIF, GPS and ICC are dropped; a made picture gets the AI mark and nothing else.
  if (mark && ext !== "gif") pipeline = pipeline.withXmp(AI_XMP);
  const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
  return { data, ext, width: info.width, height: animated && info.pageHeight ? info.pageHeight : info.height };
}

/** Null for a GIF (it may move), a picture no wider than that, or one sharp cannot draw again. */
async function storeSmallCopy(data: Buffer, ext: "png" | "jpg" | "gif", width: number): Promise<string | null> {
  if (ext === "gif" || width <= SMALL_IMAGE_WIDTH) return null;
  try {
    const sharp = (await import("sharp")).default;
    const pipeline = sharp(data, { limitInputPixels: PIXEL_LIMIT }).resize({ width: SMALL_IMAGE_WIDTH, withoutEnlargement: true });
    const small = await (ext === "jpg" ? pipeline.jpeg({ quality: 82, mozjpeg: true }) : pipeline.png({ compressionLevel: 9 })).toBuffer();
    const name = `${randomBytes(16).toString("hex")}.${ext}`;
    await putObject(`images/${name}`, small);
    return name;
  } catch (err) {
    console.warn("[images] a small copy was not made:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function storeImage(db: Db, by: User, input: { bytes: Uint8Array; filename?: string; made?: { prompt: string; requestId?: string | null; shape?: string } }): Promise<Refused | ImageRow> {
  const { bytes } = input;
  if (bytes.length === 0) return { error: IMAGE_REFUSALS.empty };
  if (bytes.length > MAX_IMAGE_BYTES) return { error: IMAGE_REFUSALS.tooLarge };
  const kind = sniffImage(bytes);
  if (kind === "svg") return { error: IMAGE_REFUSALS.svg };
  if (!kind) return { error: IMAGE_REFUSALS.notImage };
  let drawn: Awaited<ReturnType<typeof reencode>>;
  try {
    drawn = await reencode(bytes, kind, Boolean(input.made));
  } catch {
    return { error: IMAGE_REFUSALS.unreadable };
  }
  const name = `${randomBytes(16).toString("hex")}.${drawn.ext}`;
  await putObject(`images/${name}`, drawn.data);
  const smallName = await storeSmallCopy(drawn.data, drawn.ext, drawn.width);
  const originalName = (input.filename ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(images)
      .values({
        id: newId("img"),
        name,
        originalName,
        mime: drawn.ext === "jpg" ? "image/jpeg" : drawn.ext === "gif" ? "image/gif" : "image/png",
        width: drawn.width,
        height: drawn.height,
        bytes: drawn.data.length,
        smallName,
        ...(input.made ? { madeByAi: true, aiPrompt: input.made.prompt, ...(input.made.requestId ? { aiRequestId: input.made.requestId } : {}) } : {}),
        createdBy: by.id,
      })
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: input.made ? "image.made" : "image.uploaded", targetType: "image", targetId: row!.id, meta: { bytes: row!.bytes, ...(input.made?.shape ? { shape: input.made.shape } : {}) } });
    return row!;
  });
}

export const CROP_REFUSALS = {
  notFound: "That picture is not in the library any more.",
  moving: "A moving GIF cannot be cropped here: crop it before uploading it.",
  area: "Choose the part of the picture to keep inside the picture.",
  unreadable: "That picture could not be read to crop it. Upload it again.",
} as const;

function readArea(raw: unknown): CropArea | null {
  const a = raw as Partial<Record<keyof CropArea, unknown>> | null;
  if (!a || typeof a !== "object") return null;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : NaN);
  const area = { x: n(a.x), y: n(a.y), width: n(a.width), height: n(a.height) };
  const ok = area.x >= 0 && area.y >= 0 && area.width > 0 && area.height > 0 && area.x + area.width <= 1 + 1e-6 && area.y + area.height <= 1 + 1e-6;
  return ok ? area : null;
}

/**
 * Kept as a new picture: the original and every use of it stay as they were. A picture made with AI stays marked. A
 * moving GIF is refused rather than kept as one still frame.
 */
export async function cropImage(db: Db, by: User, input: { imageId: string; area: unknown; shape?: string }): Promise<Refused | ImageRow> {
  const area = readArea(input.area);
  if (!area) return { error: CROP_REFUSALS.area };
  const from = await getImage(db, input.imageId);
  if (!from) return { error: CROP_REFUSALS.notFound };
  if (from.mime === "image/gif") return { error: CROP_REFUSALS.moving };
  let cut: Buffer;
  try {
    const sharp = (await import("sharp")).default;
    const bytes = await getObject(`images/${from.name}`);
    const meta = await sharp(bytes, { limitInputPixels: PIXEL_LIMIT }).metadata();
    const pipeline = sharp(bytes, { limitInputPixels: PIXEL_LIMIT }).extract(pixelArea(area, meta.width ?? from.width, meta.height ?? from.height));
    cut = await (from.mime === "image/jpeg" ? pipeline.jpeg({ quality: 92 }) : pipeline.png()).toBuffer();
  } catch {
    return { error: CROP_REFUSALS.unreadable };
  }
  const shape = (input.shape ?? "").replace(/[^\w:.-]/g, "").slice(0, 16);
  const name = `${from.originalName.replace(/\.[a-z0-9]+$/i, "") || "Picture"}, cropped${shape ? ` ${shape}` : ""}`;
  const kept = await storeImage(db, by, { bytes: cut, filename: name, ...(from.madeByAi ? { made: { prompt: from.aiPrompt ?? "" } } : {}) });
  if ("error" in kept) return kept;
  await writeAudit(db, { actor: { type: "user", id: by.id }, action: "image.cropped", targetType: "image", targetId: kept.id, meta: { from: from.id, ...(shape ? { shape } : {}) } });
  return kept;
}

export function libraryImage(row: ImageRow): { id: string; src: string; name: string; width: number; height: number; small?: string; madeByAi?: boolean; description?: string } {
  const base = { id: row.id, src: imagePath(row.name), name: row.originalName, width: row.width, height: row.height, ...(row.smallName ? { small: imagePath(row.smallName) } : {}) };
  return row.madeByAi ? { ...base, madeByAi: true, ...(row.aiPrompt ? { description: row.aiPrompt } : {}) } : base;
}

export async function listImages(db: DbOrTx, limit = 200): Promise<ImageRow[]> {
  return db.select().from(images).orderBy(desc(images.createdAt), desc(images.id)).limit(limit);
}

/** One picture by its id, or null. */
export async function getImage(db: DbOrTx, id: string): Promise<ImageRow | null> {
  const [row] = await db.select().from(images).where(eq(images.id, id)).limit(1);
  return row ?? null;
}

export const IMAGE_PAGE_MAX = 200;

/** `after` is the last page's cursor. */
export async function searchImages(db: DbOrTx, opts: { query?: string; limit?: number; after?: string | null } = {}): Promise<{ rows: ImageRow[]; next: string | null } | { error: string }> {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? IMAGE_PAGE_MAX), 1), IMAGE_PAGE_MAX);
  const q = (opts.query ?? "").trim();
  const conds = [];
  const ms = sql`date_trunc('milliseconds', ${images.createdAt})`;
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    conds.push(or(ilike(images.originalName, like), ilike(images.aiPrompt, like))!);
  }
  if (opts.after) {
    const at = decodeCursor(opts.after);
    if (!at) return { error: "That cursor is not one this list gave: use next_cursor from the last answer." };
    // Milliseconds are what a cursor holds, so milliseconds are what is ordered and compared.
    conds.push(or(sql`${ms} < ${at.at.toISOString()}::timestamptz`, and(sql`${ms} = ${at.at.toISOString()}::timestamptz`, sql`${images.id} < ${at.id}`))!);
  }
  const rows = await db
    .select()
    .from(images)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(ms), desc(images.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { rows: page, next: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null };
}

const encodeCursor = (at: Date, id: string): string => Buffer.from(`${at.toISOString()}|${id}`).toString("base64url");
function decodeCursor(raw: string): { at: Date; id: string } | null {
  const [iso, id] = Buffer.from(raw, "base64url").toString().split("|");
  const at = iso ? new Date(iso) : null;
  return at && !Number.isNaN(at.getTime()) && id ? { at, id } : null;
}

/** Answers without a session. */
export async function readImage(db: DbOrTx, name: string): Promise<{ bytes: Buffer; mime: string } | null> {
  if (!NAME.test(name)) return null;
  const [row] = await db.select({ mime: images.mime }).from(images).where(or(eq(images.name, name), eq(images.smallName, name))).limit(1);
  if (!row) return null;
  try {
    return { bytes: await getObject(`images/${name}`), mime: row.mime };
  } catch {
    return null;
  }
}

/** A picture whose bytes cannot be read is passed over. Null when there were none left. */
export async function makeSmallCopies(db: Db, after: string | null, batch = 200): Promise<string | null> {
  const rows = await db
    .select({ id: images.id, name: images.name, width: images.width })
    .from(images)
    .where(and(isNull(images.smallName), gt(images.width, SMALL_IMAGE_WIDTH), ne(images.mime, "image/gif"), after ? gt(images.id, after) : undefined))
    .orderBy(asc(images.id))
    .limit(batch);
  for (const row of rows) {
    let bytes: Buffer;
    try {
      bytes = await getObject(`images/${row.name}`);
    } catch {
      continue;
    }
    const ext = row.name.endsWith(".png") ? "png" : "jpg";
    const smallName = await storeSmallCopy(bytes, ext, row.width);
    if (smallName) await db.update(images).set({ smallName }).where(and(eq(images.id, row.id), isNull(images.smallName)));
  }
  return rows.length ? rows[rows.length - 1]!.id : null;
}
