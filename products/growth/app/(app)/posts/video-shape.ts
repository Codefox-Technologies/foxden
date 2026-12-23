import type { VideoView } from "@/lib/social/videos";

export interface ComposerVideo {
  id: string;
  name: string;
  bytes: number;
  durationMs: number;
  width: number;
  height: number;
  alt: string;
  coverImageId: string | null;
  coverAtMs: number | null;
  /** The cover's address in the image library, or null. */
  cover: string | null;
  /** "0:48, 1080 by 1920 (upright 9:16), 61 MB, MP4, with sound". */
  facts: string;
  /** Its codec and whether its index is at its front: what X and Instagram check. */
  codec?: string | null;
  faststart?: boolean | null;
  /** Frames a second: what a Mastodon server checks. */
  frameRate?: number | null;
}

export const composerVideo = (v: VideoView): ComposerVideo => ({ id: v.id, name: v.name, bytes: v.bytes, durationMs: v.durationMs ?? 0, width: v.width ?? 0, height: v.height ?? 0, alt: v.alt, coverImageId: v.coverImageId, coverAtMs: v.coverAtMs, cover: v.cover, facts: v.facts, codec: v.videoCodec, faststart: v.faststart, frameRate: v.frameRate });
