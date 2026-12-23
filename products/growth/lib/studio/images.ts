import { and, eq } from "drizzle-orm";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import type { Refused } from "@/lib/access/manage";
import type { ImageSize } from "@codefox/shared/ai";
import { AI_WORDS, AiError, aiNotReady, imageClient, offeredImageSizes } from "@/lib/ai/client";
import type { User } from "@/lib/auth/session";
import type { Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { images } from "@/lib/db/schema";
import { storeImage, type ImageRow } from "@/lib/design/images";
import { newId } from "@/lib/ids";
import { giveBack, takeCall } from "./caps";
import { REQUEST_ID } from "./drafts";
import { outcomeUnknown, type UnknownOutcome } from "./drafter";
import { DRAFT_REFUSE, PICTURE_LIMITS, PICTURE_REFUSE, type PictureShape } from "./words";

/**
 * The person is metered. `storeImage` draws the picture again with sharp, so nothing the picture service sent is kept
 * as sent. Growth's own words go before the description, so the picture carries no lettering, no real person's face
 * and no brand's logo.
 */
export const HOUSE_WORDS = "A picture for a company's marketing. No words or letters in it. No real person's face, no brand's logo.";

export const SHAPES: Record<PictureShape, { ideal: ImageSize; fallback: ImageSize; crop: { width: number; height: number } | null; idealCrop?: { width: number; height: number } }> = {
  wide: { ideal: "1536x1024", fallback: "1536x1024", crop: null },
  square: { ideal: "1024x1024", fallback: "1024x1024", crop: null },
  tall: { ideal: "1024x1536", fallback: "1024x1536", crop: null },
  // A card stays within 1.91:1, the widest Instagram takes, so one picture serves every network of a post.
  card: { ideal: "1536x800", fallback: "1536x1024", crop: { width: 1536, height: 805 }, idealCrop: { width: 1528, height: 800 } },
  portrait: { ideal: "1024x1280", fallback: "1024x1536", crop: { width: 1024, height: 1280 } },
  banner: { ideal: "1536x864", fallback: "1536x1024", crop: { width: 1536, height: 864 } },
};
const SHAPE_NAMES = Object.keys(SHAPES) as PictureShape[];

export function askFor(shape: PictureShape, offered: readonly ImageSize[]): { size: ImageSize; crop: { width: number; height: number } | null } {
  const s = SHAPES[shape];
  return offered.includes(s.ideal) ? { size: s.ideal, crop: s.idealCrop ?? null } : { size: s.fallback, crop: s.crop };
}

export async function cropTo(bytes: Uint8Array, crop: { width: number; height: number }): Promise<Uint8Array> {
  const sharp = (await import("sharp")).default;
  return new Uint8Array(await sharp(bytes).resize({ width: crop.width, height: crop.height, fit: "cover", position: "attention" }).png().toBuffer());
}

/** Admin's MCP gateway waits 120 s for make_image and Growth's screens 120 s, so the picture service has 100. */
export const PICTURE_TIMEOUT_MS = 100_000;

async function pictureOfRequest(db: Db, byId: string, requestId: string): Promise<ImageRow | null> {
  const [row] = await db.select().from(images).where(and(eq(images.createdBy, byId), eq(images.aiRequestId, requestId))).limit(1);
  return row ?? null;
}

export async function makeImage(
  db: Db,
  by: User,
  input: { description?: unknown; shape?: unknown; requestId?: unknown },
  opts: { env?: Env; fetchImpl?: typeof fetch } = {},
): Promise<Refused | UnknownOutcome | ImageRow> {
  if (input.requestId !== undefined && input.requestId !== null && (typeof input.requestId !== "string" || !REQUEST_ID.test(input.requestId))) return { error: DRAFT_REFUSE.requestId };
  const requestId = typeof input.requestId === "string" ? input.requestId : null;
  const description = typeof input.description === "string" ? input.description.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim() : "";
  if (!description) return { error: PICTURE_REFUSE.empty };
  if (description.length > PICTURE_LIMITS.description) return { error: PICTURE_REFUSE.long };
  const shape = input.shape === undefined || input.shape === null || input.shape === "" ? "wide" : input.shape;
  if (!SHAPE_NAMES.includes(shape as PictureShape)) return { error: PICTURE_REFUSE.shape };
  const asked = askFor(shape as PictureShape, await offeredImageSizes(opts));
  // The same ask again: the picture the first made, never a second (nor a second bill).
  if (requestId) {
    const made = await pictureOfRequest(db, by.id, requestId);
    if (made) return made;
  }
  const notReady = await aiNotReady("image", opts);
  if (notReady) return { error: AI_WORDS[notReady] };
  const taken = await takeCall(db, by.id, "picture", requestId);
  if ("error" in taken) return taken;
  const client = imageClient(by, { ...opts, timeoutMs: PICTURE_TIMEOUT_MS });
  // Refused before any model call: the place under the cap is given back.
  if (!client) return giveBack(db, taken).then(() => ({ error: AI_WORDS.gateway_off }));
  let bytes: Uint8Array;
  try {
    bytes = (
      await client.generate({
        prompt: `${HOUSE_WORDS}\n\n${description}`,
        size: asked.size,
        requestId: `growth.studio.picture:${by.id}:${requestId ?? newId("img")}`,
        // Asked again only under the caller's own id, so only then does Admin keep the picture.
        ...(requestId ? { keepForRepeat: true } : {}),
      })
    ).bytes;
  } catch (err) {
    if (err instanceof AiError && (err.kind === "rate_limit" || err.status === 429)) return { error: AI_WORDS.limit };
    // Admin answers a refusal of what was described 422.
    if (err instanceof AiError && (err.kind === "refusal" || err.status === 422)) return { error: PICTURE_REFUSE.refused };
    console.warn("[ai] picture failed:", err instanceof Error ? err.message : "unknown");
    // Admin may still finish it, and answers the same id again from what it made. Anything Admin answered (a 504, a 409,
    // an outage) is definite.
    if (outcomeUnknown(err)) return { error: PICTURE_REFUSE.failed, unknown: true };
    return { error: PICTURE_REFUSE.failed };
  }
  try {
    if (asked.crop) bytes = await cropTo(bytes, asked.crop);
    const stored = await storeImage(db, by, { bytes, filename: "", made: { prompt: description, requestId, shape: shape as string } });
    return "error" in stored ? { error: PICTURE_REFUSE.failed } : stored;
  } catch (err) {
    // The same ask, finished by another press a moment earlier: its picture is the one.
    const made = requestId && isUniqueViolation(err) ? await pictureOfRequest(db, by.id, requestId) : null;
    if (made) return made;
    throw err;
  }
}
