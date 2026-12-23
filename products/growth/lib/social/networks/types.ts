import type { SocialNetworkId } from "@/lib/db/schema/social";
import type { ErrorKind } from "../errors";

/** Client-safe: a network's API lives in its `*.server.ts` sibling. */
export type NetworkId = SocialNetworkId;
export const NETWORK_IDS: readonly NetworkId[] = ["bluesky", "mastodon", "linkedin", "facebook", "instagram", "threads", "x", "tiktok", "youtube", "pinterest", "google_business", "reddit", "telegram", "discord", "slack", "other"];
export const SERVICE_ONLY_NETWORKS: readonly NetworkId[] = ["threads", "x", "tiktok", "youtube", "pinterest", "google_business", "reddit", "telegram", "discord", "slack"];

export type FigureId =
  | "likes"
  | "reposts"
  | "replies"
  | "quotes"
  | "saves"
  | "favourites"
  | "boosts"
  | "impressions"
  | "members_reached"
  | "reactions"
  | "comments"
  | "clicks"
  | "views"
  | "unique_views"
  | "shares"
  | "reach";

export type ImageType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

export interface NetworkLimits {
  text: { max: number; count: "graphemes" | "code_points" | "mastodon" | "utf16" | "x"; maxBytes?: number };
  images: {
    max: number;
    /** After Growth's re-encode. */
    maxBytes: number;
    types: readonly ImageType[];
    /** No post of words alone. */
    required: boolean;
    /** Width over height. */
    ratio?: { min: number; max: number };
  };
  title?: { max: number; required: boolean } | null;
  /** Named once by the account. */
  place?: "board" | "subreddit" | null;
  /** Null: the network takes no alt text. */
  alt: { max: number } | null;
  /**
   * `card_built`: Growth builds the card; `card_by_network`: the network does, from the address in the text;
   * `destination`: the post's own destination, never in the words (a Pinterest pin).
   */
  link: "card_built" | "card_by_network" | "address_in_text" | "destination" | "not_clickable";
  /** Growth waits rather than be refused. */
  postsPerDay?: { max: number; per: "account" };
  /** In the order shown. */
  figures: readonly FigureId[];
  /** For a network whose terms limit how long its figures may be kept. */
  keepFiguresDays?: number;
  /** As this network counts it (Growth's own ceiling where no page states one). */
  comment: { max: number };
  /** Null where the network gives none. Never added across networks. */
  bestBy: FigureId | null;
}

/** Where it differs from the network's defaults. */
export interface AccountLimits {
  textMax?: number;
  urlLength?: number;
  imagesMax?: number;
  imageBytes?: number;
  altMax?: number;
  /** A Mastodon server's `video_size_limit`. */
  videoBytes?: number;
  /** Width times height (its `video_matrix_limit`). */
  videoPixels?: number;
  /** Its `video_frame_rate_limit`. */
  videoFrameRate?: number;
}

export interface NetworkFile {
  id: NetworkId;
  label: string;
  kinds: readonly ("profile" | "page")[];
  /** `service`: only through the company's posting service; `manual`: posted to by hand only. */
  connect: "app_password" | "oauth" | "oauth_pages" | "token" | "service" | "manual";
  /** For a network whose own mark Growth does not draw. */
  icon?: string;
  limits: NetworkLimits;
  /** As this network counts it. */
  measure(text: string, account?: { limits?: AccountLimits | Record<string, unknown> }): number;
  /** From the network's id for it. */
  postUrl(remoteId: string, account: { handle: string; server?: string | null; remoteId: string }): string;
  figureWords: Partial<Record<FigureId, { label: string; means: string }>>;
  noFigures: string;
}

export interface Identity {
  remoteId: string;
  handle: string;
  displayName: string;
  profileUrl: string | null;
  server?: string | null;
  limits?: AccountLimits;
  tokenExpiresAt?: Date | null;
}

export interface RenditionImage {
  imageId: string;
  alt: string;
  width: number;
  height: number;
  type: string;
}

/** The exact thing a target sends. */
/** A thread of replies, one under the other. */
export const THREAD_NETWORKS: readonly NetworkId[] = ["x", "bluesky", "mastodon", "threads"];

export interface RenditionPart {
  text: string;
  images: RenditionImage[];
}

export interface Rendition {
  /** Each replies to the one before; absent: one post. */
  parts?: RenditionPart[];
  network: NetworkId;
  text: string;
  images: RenditionImage[];
  /** Only where the network takes one and there are no pictures. */
  card: { url: string; title: string; description: string; image: string | null } | null;
  /** In the text, or as the card. */
  link: string | null;
  langs: string[];
  /** Posted under it right after, text only. */
  comment?: { text: string } | null;
  title?: string | null;
  /** A Pinterest board's id, a subreddit. */
  place?: string | null;
  video?: RenditionVideo | null;
  document?: RenditionDocument | null;
  /** TikTok, as the person chose: never a default (its Content Sharing Guidelines). Absent on a line posted by hand. */
  privacy?: string;
  /** X, when the person chose fewer than everyone. */
  replies?: "following" | "mentioned" | "subscribers" | "verified";
}

export interface RenditionDocument {
  documentId: string;
  name: string;
  bytes: number;
  pages: number;
  sha256: string;
  title: string;
}

export interface VideoSource {
  size: number;
  chunks(): AsyncIterable<Uint8Array>;
}
/** The cover is a JPEG under 8 MB, at most 1,920 wide. */
export interface VideoBytes {
  video(videoId: string): Promise<VideoSource>;
  cover(imageId: string): Promise<{ bytes: Uint8Array; mime: string }>;
  document?(documentId: string): Promise<VideoSource>;
}

export interface RenditionVideo {
  videoId: string;
  bytes: number;
  durationMs: number;
  width: number;
  height: number;
  /** Empty: none. */
  alt: string;
  coverImageId: string | null;
  coverAtMs: number | null;
  way: "post" | "reel" | "story";
  /** Instagram: a reel shown in the feed too. */
  inFeed?: boolean;
  /** YouTube's; TikTok's is the rendition's own `privacy`. */
  privacy?: string;
  /** YouTube: it goes as a Short. */
  short?: boolean;
  /** By the posting service, asked only where the network would refuse it as it is. */
  process?: boolean;
}

/** The stage its publish kept holds a Bluesky post's cid. */
export interface CommentCtx {
  postId: string;
  accountId: string;
  postRemoteId: string;
  postStage: Record<string, unknown>;
  key: string;
  firstAttemptAt: Date;
}

export interface Published {
  remoteId: string;
  url: string;
  at: Date;
}

/**
 * `pending`: a service is still publishing it; asked again later under the same key and stage, never counted as a
 * try, never "did not go".
 */
export type Outcome =
  | ({ kind: "published" } & Published)
  // `reason`: the account's broken reason the failure itself names. `notKnown`: the network has it in some form, not as
  // a post (TikTok's inbox draft): never sent again.
  | { kind: ErrorKind; detail: string; retryAfter?: Date; unreadable?: true; reason?: string; notKnown?: true; errorCode?: string }
  | { kind: "pending"; detail: string; retryAfter: Date };

export type Found = "cannot_tell" | "absent" | { found: Published };

/** Bluesky names it by uri and cid. */
export interface PostRef {
  id: string;
  cid?: string;
}

export interface TargetCtx {
  /** From 1; absent: the first, or a post of one part. */
  part?: number;
  replyTo?: { root: PostRef; parent: PostRef };
  postId: string;
  accountId: string;
  key: string;
  stage: Record<string, unknown>;
  saveStage(stage: Record<string, unknown>): Promise<void>;
  firstAttemptAt: Date;
}

export type Figures = Partial<Record<FigureId, number>>;
/** Null when the network no longer has the post. */
export type FiguresRead = Map<string, Figures | null>;

/** `followers` null: it gave none. */
export interface Audience {
  followers: number | null;
  following?: number | null;
  posts?: number | null;
}

/** Else nothing, never read as 0. */
export const counted = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 2_000_000_000 ? v : null);
