import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { images } from "@/lib/db/schema";
import { getObject } from "@/lib/storage";
import { AI_XMP } from "@/lib/studio/ai-mark";
import { SocialError } from "./errors";

/**
 * Re-encoded at publish, never at release, from the image library's own copy: at the quality that fits the network's
 * byte limit and never above it, metadata dropped.
 */

/** A "decompression bomb" is refused. */
const PIXEL_LIMIT = 80_000_000;
const QUALITIES = [85, 78, 70, 60, 50, 40];

export async function reencodeFor(bytes: Uint8Array, opts: { maxBytes: number; maxWidth: number; minWidth?: number; /** The copy carries the studio's mark. */ madeByAi?: boolean }): Promise<{ data: Buffer; width: number; height: number; mime: "image/jpeg" }> {
  const sharp = (await import("sharp")).default;
  // Never enlarged past its own width except up to the network's least.
  const meta = await sharp(bytes, { limitInputPixels: PIXEL_LIMIT }).metadata();
  // EXIF orientations 5 to 8 turn the picture a quarter: its width as seen is its stored height.
  const own = ((meta.orientation ?? 1) >= 5 ? meta.height : meta.width) ?? opts.maxWidth;
  let width = Math.min(opts.maxWidth, Math.max(own, opts.minWidth ?? 0));
  for (let round = 0; round < 4; round++) {
    for (const quality of QUALITIES) {
      let pipeline = sharp(bytes, { limitInputPixels: PIXEL_LIMIT })
        .rotate()
        .resize({ width })
        .flatten({ background: { r: 255, g: 255, b: 255 } })
        .jpeg({ quality, mozjpeg: true });
      if (opts.madeByAi) pipeline = pipeline.withXmp(AI_XMP);
      const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
      if (data.length <= opts.maxBytes) {
        if (opts.minWidth && info.width < opts.minWidth) throw new SocialError("refused", `This picture is ${info.width} pixels wide; it needs to be at least ${opts.minWidth}.`);
        return { data, width: info.width, height: info.height, mime: "image/jpeg" };
      }
    }
    width = Math.round(width * 0.75);
  }
  throw new SocialError("refused", "This picture could not be made small enough for this network.");
}

export async function pictureFor(dbx: DbOrTx, imageId: string, opts: { maxBytes: number; maxWidth: number; minWidth?: number }): Promise<{ bytes: Uint8Array; mime: string }> {
  const [row] = await dbx.select({ name: images.name, madeByAi: images.madeByAi }).from(images).where(eq(images.id, imageId)).limit(1);
  if (!row) throw new SocialError("refused", "A picture of this post is no longer in the image library.");
  const out = await reencodeFor(await getObject(`images/${row.name}`), { ...opts, madeByAi: row.madeByAi });
  return { bytes: out.data, mime: out.mime };
}

/** Names nothing about what it holds. */
export const randomKey = (folder: "cards" | "social"): string => `${folder}/${randomBytes(16).toString("hex")}.jpg`;

/** Meta's containers live a day, and fetch within it. */
export const RENDITION_TTL_MS = 48 * 3_600_000;

/** At an address Meta's servers can fetch, under a random name, for 48 hours, then swept with its object. */
export async function publicPictures(db: DbOrTx, postId: string, accountId: string, imageIds: readonly string[], baseUrl: string): Promise<string[]> {
  const { putObject } = await import("@/lib/storage");
  const { socialRenditions } = await import("@/lib/db/schema");
  const urls = [];
  for (const id of imageIds) {
    const pic = await pictureFor(db, id, { maxBytes: 8_000_000, maxWidth: 1440, minWidth: 320 });
    const key = randomKey("social");
    await putObject(key, Buffer.from(pic.bytes));
    const name = key.slice("social/".length);
    await db.insert(socialRenditions).values({ name, postId, accountId });
    urls.push(`${baseUrl}/api/public/social-images/${name}`);
  }
  return urls;
}
