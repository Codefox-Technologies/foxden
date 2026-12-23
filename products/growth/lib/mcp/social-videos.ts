import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { uploadVideoBytes, uploadVideoFromUrl, INTAKE_REFUSE } from "@/lib/social/video-intake";
import { deleteVideo, getVideo, listVideos, postsHolding, postsKeepingEarlier, updateVideo, VIDEO_ALT_MAX, VIDEO_MAX_BYTES, type VideoView } from "@/lib/social/videos";
import { sizeWords } from "@/lib/social/mp4";
import { ADD, answer, CHANGE, confirmProp, DESTROY, READ, refuse, type Tool } from "./kit";

/**
 * A video goes nowhere until a person releases a post carrying it, so anyone who can use Growth, an assistant
 * included, works on them; one a post that has not gone holds is never deleted.
 */

const VIDEO_ID = { type: "string", description: "The video's id (vid_...), from list_videos or upload_video" } as const;

const out = (v: VideoView) => ({
  video_id: v.id,
  name: v.name,
  facts: v.facts,
  seconds: v.durationMs === null ? null : Math.round(v.durationMs / 100) / 10,
  width: v.width,
  height: v.height,
  bytes: v.bytes,
  codec: v.videoCodec,
  sound: v.audioCodec !== null,
  cover: v.cover ? { image_id: v.coverImageId, at_ms: v.coverAtMs, src: v.cover } : null,
  alt: v.alt,
  uploaded_at: iso(v.createdAt),
});

const listVideosTool: Tool = {
  def: {
    name: "list_videos",
    title: "List the video library",
    description:
      "The videos uploaded for posts, newest first. As the composer's Add a video shows them: each video_id, name, " +
      "length, size, shape and codec in one line (facts), its cover and its alt text. q narrows by words in the names; " +
      "after takes the next page's cursor. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Optional: words in the video's name" },
        after: { type: "string", description: "Optional: the next cursor a previous call answered" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Optional: how many, 48 by default" },
      },
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const page = await listVideos(getDb(), { q: strArg(args.q), after: strArg(args.after) || null, limit: typeof args.limit === "number" ? args.limit : undefined });
    return answer({ videos: page.rows.map(out), next: page.next });
  },
};

const getVideoTool: Tool = {
  def: {
    name: "get_video",
    title: "Read one video",
    description:
      "One video of the library. Its facts (length, size, shape, codec, sound), its cover and alt text, the posts that " +
      `still need it (and the scheduled ones that keep an earlier cover or alt text), and its file's address in ${HEAD.name}, where a person downloads it to post it by hand. ` +
      "Changes nothing.",
    inputSchema: { type: "object", properties: { video_id: VIDEO_ID }, required: ["video_id"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const db = getDb();
    const v = await getVideo(db, strArg(args.video_id));
    if (!v || v.state !== "ready") return refuse("That video is not in the library: list_videos names each one.");
    const held = await postsHolding(db, v.id);
    // The scheduled posts that go with an earlier cover or alt text, as they were released.
    const kept = await postsKeepingEarlier(db, { id: v.id, coverImageId: v.coverImageId, coverAtMs: v.coverAtMs, alt: v.alt });
    return answer({
      video: out(v),
      held_by: held.map((p) => ({ post_id: p.id, name: p.name })),
      ...(kept.length ? { keeps_earlier: kept.map((p) => ({ post_id: p.id, name: p.name })) } : {}),
      file: `${env().BASE_URL}/api/social/videos/${v.id}/file?download=1`,
    });
  },
};

const uploadVideoTool: Tool = {
  def: {
    name: "upload_video",
    title: "Upload a video for posts",
    description:
      `Add an MP4 video to the library, to put on a post. As the composer's Add a video does, for create_post or ` +
      `update_post (video_id): its bytes as content_base64 or a foxden-file:<id> handle (a call carries about 4 MB, so ` +
      `a short clip), or a public https url whose answer is video/mp4 and says its length, fetched as a stream, no ` +
      `redirect followed, up to ${sizeWords(VIDEO_MAX_BYTES)}. It is read for what it is, without re-encoding: H.264 ` +
      "or HEVC video, its length, size and shape; anything else is refused with what to do. Returns the video.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: 120, description: "Optional: the video's name in the library; the file's name otherwise" },
        content_base64: { type: "string", description: "The video's bytes as base64, or a foxden-file:<id> handle (or give url)" },
        url: { type: "string", description: "Or: the video's own public https address (an MP4, Content-Type video/mp4)" },
      },
    },
    annotations: { ...ADD, openWorldHint: true },
  },
  handler: async (ctx, args) => {
    const b64 = strArg(args.content_base64);
    const url = strArg(args.url);
    if (b64 && url) return refuse(INTAKE_REFUSE.oneWay);
    const db = getDb();
    const name = strArg(args.name);
    const done = url ? await uploadVideoFromUrl(db, ctx.user, { url, name }) : b64 ? await uploadVideoBytes(db, ctx.user, { name: name || "Video", base64: b64 }) : { error: `${INTAKE_REFUSE.base64} Or give its url.` };
    if (isRefused(done)) return refuse(done.error);
    return answer({ video: out((await getVideo(db, done.id))!) });
  },
};

const updateVideoTool: Tool = {
  def: {
    name: "update_video",
    title: "Name a video, set its cover or alt text",
    description:
      "Change a library video's name, alt text or cover. Its alt text says what it shows, for people who cannot see it (the networks that take " +
      `alt text get it, up to ${VIDEO_ALT_MAX.toLocaleString("en-GB")} characters); its cover is a picture from the image library ` +
      "(cover_image_id, from upload_image or list_images), with cover_at_ms when that picture is a frame of the video " +
      "at that time; clear_cover removes it. A new cover or alt text changes the posts that carry the video: a draft or " +
      "an ask takes a new version (an ask is then stale); a scheduled post keeps what it was released with (said).",
    inputSchema: {
      type: "object",
      properties: {
        video_id: VIDEO_ID,
        name: { type: "string", maxLength: 120, description: "Optional: a new name" },
        alt: { type: "string", description: "Optional: the alt text; empty removes it" },
        cover_image_id: { type: "string", description: "Optional: the cover picture's image id (img_...)" },
        cover_at_ms: { type: "integer", minimum: 0, description: "Optional, with cover_image_id: the frame's time in the video, in milliseconds" },
        clear_cover: { type: "boolean", description: "Optional: true removes the cover (each network then chooses its own frame)" },
      },
      required: ["video_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const cover = args.clear_cover === true ? null : args.cover_image_id !== undefined ? { imageId: args.cover_image_id, atMs: args.cover_at_ms } : undefined;
    const done = await updateVideo(getDb(), ctx.user, strArg(args.video_id), { name: args.name, alt: args.alt, cover });
    return isRefused(done) ? refuse(done.error) : answer({ video: out(done), ...(done.said ? { said: done.said } : {}) });
  },
};

const deleteVideoTool: Tool = {
  def: {
    name: "delete_video",
    title: "Delete a video from the library",
    description:
      "Delete a video from the library, its file with it. Refused while a post still needs it (a draft, one waiting, " +
      "scheduled or going out, a line that did not go or is still to post by hand), naming each. What already went " +
      "stays where it went. Pass confirm equal to video_id.",
    inputSchema: { type: "object", properties: { video_id: VIDEO_ID, ...confirmProp("video_id") }, required: ["video_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "video_id" },
  },
  handler: async (ctx, args) => {
    const done = await deleteVideo(getDb(), ctx.user, strArg(args.video_id));
    return isRefused(done) ? refuse(done.error) : answer({ deleted: done.id });
  },
};

export const videoTools: readonly Tool[] = [listVideosTool, getVideoTool, uploadVideoTool, updateVideoTool, deleteVideoTool];
