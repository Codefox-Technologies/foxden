import type { NetworkOptions } from "@/lib/db/schema/social";
import type { NetworkId } from "./networks/types";
import { reachOf, SERVICES, type ServiceId } from "./services";

/**
 * Client-safe. Growth never re-encodes a video, so one that does not fit is a stop at that network with its way out,
 * never a failure at its time. "(U)" in `unsure` marks a number no page settled, kept as the lowest the pages give
 * until a live run confirms it.
 */

export type VideoWay = "post" | "reel" | "story";

export interface VideoRule {
  maxBytes: number;
  /** Where a network states one (LinkedIn's 75 KB). */
  minBytes?: number;
  minSeconds: number;
  maxSeconds: number | null;
  /** Width over height, as a stop; null takes any. */
  ratio?: { min: number; max: number; words: string } | null;
  /** What no page settled. */
  unsure?: string;
}

export interface NetworkVideo {
  /** The default first. */
  ways: readonly VideoWay[];
  rules: Partial<Record<VideoWay, VideoRule>>;
  /** Null when it takes none. */
  alt: number | null;
  /** Absent: H.264 and HEVC, as the library does. */
  codecs?: readonly string[];
  /** It refuses a file whose index is not at its front ("fast start"). */
  faststart?: true;
  source: string;
}

/** When asked. Outstand bills it, so asked only where the video needs it. */
export const REENCODES: readonly ServiceId[] = ["outstand"];

const MB = 1_000_000;
const UPRIGHT = { min: 0.5, max: 0.6, words: "upright 9:16" };

/** A network missing here takes no video from Growth. */
export const VIDEO_LIMITS: Readonly<Partial<Record<NetworkId, NetworkVideo>>> = {
  bluesky: {
    ways: ["post"],
    rules: { post: { maxBytes: 100 * MB, minSeconds: 1, maxSeconds: 180, unsure: "Bluesky's 100 MB and three minutes are its app's; the account's own server may take less (U)." } },
    alt: 1000,
    source: "docs.bsky.app, tutorials/video (an MP4 as a blob on the account's own server, app.bsky.embed.video)",
  },
  mastodon: {
    ways: ["post"],
    // The server's own `video_size_limit` replaces this where it says one. Mastodon's default is 99 MiB.
    rules: { post: { maxBytes: 99 * 1024 * 1024, minSeconds: 0, maxSeconds: null, unsure: "A server that does not say its video limit is held to Mastodon's default, 99 MiB (U)." } },
    alt: 1500,
    source: "docs.joinmastodon.org, methods/media and methods/instance (video_size_limit), as the B5 design read them on 5 Dec 2026",
  },
  linkedin: {
    ways: ["post"],
    rules: { post: { maxBytes: 500 * MB, minBytes: 75_000, minSeconds: 3, maxSeconds: 30 * 60 } },
    alt: null,
    source: "LinkedIn's Videos API, as the B5 design read it on 5 Dec 2026 (75 KB to 500 MB, 3 seconds to 30 minutes)",
  },
  facebook: {
    ways: ["post", "reel", "story"],
    rules: {
      post: { maxBytes: 4_000 * MB, minSeconds: 1, maxSeconds: 240 * 60 },
      reel: { maxBytes: 4_000 * MB, minSeconds: 3, maxSeconds: 90, ratio: UPRIGHT },
      story: { maxBytes: 4_000 * MB, minSeconds: 3, maxSeconds: 60 },
    },
    alt: null,
    source: "Upload-Post's upload-video page (REELS 3 to 90 s, STORIES up to 60 s, VIDEO up to 4 hours); Zernio's and Outstand's Facebook pages",
  },
  instagram: {
    // A single video never goes as a feed video: it is a reel, shown in the feed too unless a person says not.
    ways: ["reel", "story"],
    rules: {
      reel: { maxBytes: 300 * MB, minSeconds: 3, maxSeconds: 15 * 60, unsure: "300 MB is Zernio's stated cap for a reel; Upload-Post's is not stated (U)." },
      story: { maxBytes: 100 * MB, minSeconds: 3, maxSeconds: 60 },
    },
    alt: null,
    faststart: true,
    source: "Outstand's and Zernio's Instagram pages (reels 3 s to 15 min; stories 3 to 60 s, 100 MB); Outstand's video-processing page (Instagram refuses a file whose index is not at its front)",
  },
  threads: { ways: ["post"], rules: { post: { maxBytes: 1_000 * MB, minSeconds: 0, maxSeconds: 300 } }, alt: 1000, source: "Threads' media page via Upload-Post's character limits (1 GB, 300 s; alt 1,000)" },
  x: { ways: ["post"], rules: { post: { maxBytes: 512 * MB, minSeconds: 0.5, maxSeconds: 140 } }, alt: 1000, codecs: ["avc1", "avc3"], source: "X's media upload limits via Upload-Post's upload-video page (x_alt_text 1,000); X's media best practices (H.264 video only)" },
  tiktok: { ways: ["post"], rules: { post: { maxBytes: 4_000 * MB, minSeconds: 3, maxSeconds: 600 } }, alt: null, source: "Upload-Post's upload-video page (MP4, 4 GB, 3 to 600 s); Zernio's TikTok page" },
  youtube: {
    ways: ["post"],
    rules: { post: { maxBytes: 4_000 * MB, minSeconds: 1, maxSeconds: 15 * 60, unsure: "15 minutes is an unverified channel's; a verified one takes up to 12 hours." } },
    alt: null,
    source: "Zernio's and Outstand's YouTube pages (15 minutes unverified); Upload-Post's 4 GB file",
  },
  pinterest: { ways: ["post"], rules: { post: { maxBytes: 2_000 * MB, minSeconds: 4, maxSeconds: 15 * 60, unsure: "Pinterest's 4 seconds to 15 minutes are its own help pages', not a service's (U)." } }, alt: 500, source: "Upload-Post's upload-video page (pinterest_alt_text 500)" },
  // 75 MB is Google's own; Upload-Post re-encodes a file over 12 MB and refuses only what is still over 28 MB after it.
  google_business: { ways: ["post"], rules: { post: { maxBytes: 75 * MB, minSeconds: 0, maxSeconds: 30, unsure: "What a service other than Upload-Post does with a file over 28 MB is not stated (U)." } }, alt: null, source: "Google Business Profile's photo and video guidelines (75 MB, 30 seconds); Upload-Post's upload-video page (re-encoded over 12 MB, refused over 28 MB after it)" },
  reddit: { ways: ["post"], rules: { post: { maxBytes: 1_000 * MB, minSeconds: 0, maxSeconds: 15 * 60, unsure: "Reddit's 1 GB and 15 minutes are the earlier network file's (U); no service posts to Reddit now." } }, alt: null, source: "the posting services' network file for Reddit (6 Dec 2026)" },
  telegram: { ways: ["post"], rules: { post: { maxBytes: 50 * MB, minSeconds: 0, maxSeconds: null } }, alt: null, source: "Telegram Bot API, sendVideo (50 MB by upload)" },
  discord: {
    ways: ["post"],
    rules: { post: { maxBytes: 20 * 1024 * 1024, minSeconds: 0, maxSeconds: null, unsure: "20 MiB is Upload-Post's discord_max_file_mb default; Discord's own limit for a server without boosts is lower (10 MiB since late 2024, not confirmed here) (U)." } },
    alt: 1000,
    source: "Upload-Post's upload-video page (discord_max_file_mb, 20 MiB by default)",
  },
};

/** `null`: no video there at all. */
export const SERVICE_VIDEO: Readonly<Record<ServiceId, Partial<Record<NetworkId, { ways?: readonly VideoWay[]; rules?: Partial<Record<VideoWay, Partial<VideoRule>>> }>>>> = {
  upload_post: {},
  outstand: {
    // Through Outstand: 1 second to 20 minutes, 1 GB.
    facebook: { rules: { post: { maxBytes: 1_000 * MB, maxSeconds: 20 * 60 } } },
    tiktok: { rules: { post: { unsure: "Outstand reads a TikTok creator's longest video from TikTok itself; 600 s is the services' (U)." } } },
  },
  zernio: {},
};

export const WAY_WORDS: Record<VideoWay, string> = { post: "a video post", reel: "a reel", story: "a story" };
export const WAY_LABELS: Record<VideoWay, string> = { post: "Video post", reel: "Reel", story: "Story" };

/** Null when it takes no video from Growth. */
export function videoOf(network: NetworkId, service: ServiceId | null | undefined): NetworkVideo | null {
  const base = VIDEO_LIMITS[network];
  if (!base) return null;
  const narrow = service ? SERVICE_VIDEO[service][network] : undefined;
  if (!narrow) return base;
  const ways = narrow.ways ?? base.ways;
  const rules: Partial<Record<VideoWay, VideoRule>> = {};
  for (const w of ways) if (base.rules[w]) rules[w] = { ...base.rules[w]!, ...(narrow.rules?.[w] ?? {}) };
  return { ...base, ways, rules };
}

/** Null where it can. Such a line goes by hand, never a stop; one already by hand has no gap. */
export function videoGap(a: { network: NetworkId; route?: string | null; service?: ServiceId | null }, label: string, app: string): string | null {
  if (a.route === "manual" || a.network === "other") return null;
  if (!VIDEO_LIMITS[a.network]) return `${label} takes no video from ${app}`;
  if (a.service) return reachOf(a.service, a.network)?.video === false ? `${SERVICES[a.service].name} does not post video to ${label}` : null;
  if (a.route === "direct" && a.network !== "bluesky" && a.network !== "mastodon") return `Video goes to ${label} through the company's posting service, and this account is connected directly`;
  return null;
}

export const fitsWay = (rule: VideoRule | undefined, v: { durationMs: number; width: number; height: number }): boolean =>
  !!rule && v.durationMs >= rule.minSeconds * 1000 && (rule.maxSeconds === null || v.durationMs <= rule.maxSeconds * 1000) && (!rule.ratio || (v.width / v.height >= rule.ratio.min && v.width / v.height <= rule.ratio.max));

/** Facebook's default is a reel where the video fits one (upright, 3 to 90 seconds), else a video post. */
export function wayOf(network: NetworkId, nv: NetworkVideo, options: NetworkOptions, v: { durationMs: number; width: number; height: number }): VideoWay {
  const chosen = network === "instagram" ? options.instagram?.as : network === "facebook" ? options.facebook?.as : undefined;
  if (chosen && nv.ways.includes(chosen)) return chosen;
  if (network === "facebook") return fitsWay(nv.rules.reel, v) ? "reel" : "post";
  return nv.ways[0]!;
}

export const TIKTOK_PRIVACY = {
  everyone: { level: "PUBLIC_TO_EVERYONE", words: "everyone" },
  friends: { level: "MUTUAL_FOLLOW_FRIENDS", words: "your friends" },
  followers: { level: "FOLLOWER_OF_CREATOR", words: "your followers" },
  only_me: { level: "SELF_ONLY", words: "only you" },
} as const;
export type TikTokPrivacy = keyof typeof TIKTOK_PRIVACY;
/** TikTok's guidelines forbid choosing it for them. */
export const TIKTOK_CHOOSE = "Choose who can see it on TikTok: everyone, your friends, your followers or only you. TikTok asks that nobody chooses it for you.";
export const YOUTUBE_PRIVACY = ["public", "unlisted", "private"] as const;
export type YouTubePrivacy = (typeof YOUTUBE_PRIVACY)[number];

/** Upright or square and at most three minutes (YouTube's rule). */
export const isShort = (v: { durationMs: number; width: number; height: number }) => v.width <= v.height && v.durationMs <= 180_000;
