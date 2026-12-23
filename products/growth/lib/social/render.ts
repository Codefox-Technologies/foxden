import { HEAD } from "@/lib/brand/head";
import type { NetworkOptions } from "@/lib/db/schema/social";
import { NETWORKS } from "./networks";
import { TELEGRAM_CAPTION_MAX } from "./networks/messaging";
import { utf8Bytes } from "./networks/measure";
import { X_REPLY_WORDS } from "./networks/x";
import { mentionAdvice } from "./mentions";
import { codecName, lengthWords, sizeWords } from "./mp4";
import { DOCUMENT_REFUSE, DOCUMENT_TITLE_MAX, SENDS_PDF } from "./document-limits";
import { reachOf, SERVICES, type ServiceId } from "./services";
import { isShort, REENCODES, TIKTOK_CHOOSE, TIKTOK_PRIVACY, videoOf, WAY_LABELS, WAY_WORDS, wayOf, type TikTokPrivacy } from "./video-limits";
import { THREAD_NETWORKS } from "./networks/types";
import type { AccountLimits, NetworkFile, NetworkId, NetworkLimits, Rendition, RenditionDocument, RenditionImage, RenditionVideo } from "./networks/types";

/**
 * Pure and client-safe: the composer, the server and a release run the same code, and a release freezes its output.
 * It reads no database, no clock and no network.
 */

export interface DraftForRender {
  text: string;
  versions: Partial<Record<NetworkId, { text: string }>>;
  link: { url: string; title: string; description: string; image: string | null; fetch: "ok" | "failed"; short?: boolean } | null;
  media: RenditionImage[];
  thread?: Array<{ text: string; images: RenditionImage[] }>;
  langs?: string[];
  /** An empty version: none on that network. */
  firstComment?: { text: string; versions?: Partial<Record<NetworkId, { text: string }>> } | null;
  title?: string;
  /** A post carries pictures or one video. */
  video?: DraftVideo | null;
  document?: DraftDocument | null;
  options?: NetworkOptions;
}

export interface DraftDocument {
  id: string;
  name: string;
  bytes: number;
  pages: number;
  sha256: string;
}

export interface DraftVideo {
  id: string;
  bytes: number;
  durationMs: number;
  width: number;
  height: number;
  alt: string;
  coverImageId: string | null;
  coverAtMs: number | null;
  /** Its codec (`avc1`, `hvc1`...) and whether its index is at its front, where known. */
  codec?: string | null;
  faststart?: boolean | null;
  /** A Mastodon server's own limit reads it. */
  frameRate?: number | null;
}

export interface AccountForRender {
  network: NetworkId;
  handle: string;
  limits?: AccountLimits | Record<string, unknown>;
  /** Already left out where the post leaves it off (null or absent: none). */
  signature?: string | null;
  /** Null or absent: it may. */
  cannotComment?: string | null;
  /** Its row of the one table says what it can do there. */
  service?: ServiceId | null;
  place?: string | null;
  /** `direct`, `service`, `fake`, `manual`. */
  route?: string | null;
}

export interface Finding {
  network: NetworkId;
  severity: "stop" | "advice";
  code: string;
  words: string;
}

export interface Rendered {
  rendition: Rendition;
  findings: Finding[];
  /** A thread's: its first part's. */
  length: { used: number; max: number };
  lengths: number[];
  signed: boolean;
  /** Null when it has none. */
  commentLength: { used: number; max: number } | null;
}

const figure = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export function limitsFor(network: NetworkFile, account?: { limits?: AccountLimits | Record<string, unknown> }): NetworkLimits {
  const own = (account?.limits ?? {}) as AccountLimits;
  const base = network.limits;
  return {
    ...base,
    text: { ...base.text, max: own.textMax ?? base.text.max },
    images: { ...base.images, max: own.imagesMax ?? base.images.max, maxBytes: own.imageBytes ?? base.images.maxBytes },
    alt: base.alt ? { max: own.altMax ?? base.alt.max } : null,
  };
}

function ratioWords(width: number, height: number): string {
  const r = width / height;
  const known: Array<[number, string]> = [[1, "1:1"], [4 / 5, "4:5"], [3 / 4, "3:4"], [2 / 3, "2:3"], [9 / 16, "9:16"], [16 / 9, "16:9"], [3 / 2, "3:2"], [4 / 3, "4:3"], [1.91, "1.91:1"], [2, "2:1"], [3, "3:1"]];
  const near = known.find(([k]) => Math.abs(k - r) < 0.01);
  return near ? near[1] : `${(Math.round(r * 100) / 100).toString()}:1`;
}

const HASHTAG = /(^|\s)#[^\s#]+/g;
const AT_TAG = /(^|\s)@[\w.]+/g;

export function renderTarget(post: DraftForRender, account: AccountForRender): Rendered {
  const network = NETWORKS[account.network];
  const limits = limitsFor(network, account);
  const label = network.label;
  const findings: Finding[] = [];
  const stop = (code: string, words: string) => findings.push({ network: account.network, severity: "stop", code, words });
  const advise = (code: string, words: string) => findings.push({ network: account.network, severity: "advice", code, words });

  const rest = post.thread ?? [];
  const own0 = post.versions[account.network]?.text;
  // As replies where the network has them and its route can; any other network gets one post: its own version, else
  // every part's words a blank line apart, with every part's pictures.
  const threaded = rest.length > 0 && THREAD_NETWORKS.includes(account.network);
  let text = (own0 ?? (threaded ? post.text : [post.text, ...rest.map((x) => x.text)].map((x) => x.trim()).filter(Boolean).join("\n\n"))).trim();
  const images = threaded ? post.media : [...post.media, ...rest.flatMap((x) => x.images)];
  const more = threaded ? rest.map((x) => ({ text: x.text.trim(), images: x.images })) : [];
  if (rest.length && !threaded) {
    advise("thread_joined", own0 !== undefined ? `${label} takes no threads: it gets its own version as one post. The words of the other parts are not sent there.` : `${label} takes no threads: it gets all ${rest.length + 1} parts as one post, a blank line apart.`);
  }
  const link = post.link?.url ? post.link : null;
  let card: Rendition["card"] = null;

  if (link) {
    const inText = [text, ...more.map((x) => x.text)].some((x) => x.includes(link.url));
    const addLink = () => {
      if (!inText) text = text ? `${text}\n\n${link.url}` : link.url;
    };
    if (limits.link === "destination") {
      // It travels beside the words, never in them (a pin).
    } else if (limits.link === "not_clickable") {
      if (inText) text = text.replace(link.url, "").replace(/\n{3,}/g, "\n\n").trim();
      advise("link_left_out", `${label} does not make links clickable, so the link is left out.`);
    } else if (images.length || post.video || post.document) {
      addLink();
      const what = post.document ? "a PDF" : post.video ? "a video" : "pictures";
      if (limits.link === "card_built" || account.network === "facebook") advise("pictures_over_card", `${label} shows either ${what} or a link card: the ${post.document ? "PDF is" : post.video ? "video is" : "pictures are"} shown and the link stays in the text.`);
    } else if (limits.link === "card_built") {
      if (link.fetch === "ok") card = { url: link.url, title: link.title, description: link.description, image: link.image };
      else addLink();
    } else if (account.network === "facebook") {
      // Facebook reads the page's own card from the address it is given beside the text.
    } else addLink();
  }

  const sends = [{ text, images }, ...more];
  const part = (i: number) => (sends.length > 1 ? `part ${i + 1} of ${sends.length}` : "");

  // Counted with the words; not twice when they already end with it, and never on a post with no words of its own.
  const last = sends[sends.length - 1]!;
  const signature = account.signature?.trim() ?? "";
  const signed = !!signature && !!last.text && !last.text.endsWith(signature);
  if (signed) last.text = `${last.text}\n\n${signature}`;
  text = sends[0]!.text;

  if (account.network === "mastodon" && post.link?.short) advise("short_link", "Mastodon readers like to see where a link goes; a short link hides it.");

  const lengths = sends.map((x) => network.measure(x.text, account));
  const used = lengths[0]!;
  const draftVideo = post.video ?? null;
  const draftDocument = post.document ?? null;
  const takesVideo = !!videoOf(account.network, null);
  if (limits.images.required && !images.length && !draftVideo && !draftDocument) stop("picture_required", limits.images.max === 0 ? `${label} needs a video.` : takesVideo ? `${label} needs a video or at least one picture.` : `${label} needs at least one picture.`);
  sends.forEach((x, i) => {
    const at = part(i);
    const signedHere = signed && x === last;
    if (!x.text && !x.images.length && !((draftVideo || draftDocument) && i === 0)) stop("empty", at ? `Part ${i + 1} of ${sends.length} is empty: write it or remove it.` : "Write the post first.");
    if (lengths[i]! > limits.text.max) stop("too_long", `${label}: ${at || "this"} is ${figure(lengths[i]!)} characters${signedHere ? " with the signature" : ""}; ${label} takes ${figure(limits.text.max)}.${signedHere ? " Shorten it, or leave the signature out." : ""}`);
    if (limits.text.maxBytes && utf8Bytes(x.text) > limits.text.maxBytes) stop("too_many_bytes", `${label}: ${at || "this"} is ${figure(utf8Bytes(x.text))} bytes; ${label} takes ${figure(limits.text.maxBytes)}.`);
    if (x.images.length > limits.images.max) stop("too_many_pictures", limits.images.max === 0 ? `${label} takes no pictures.` : `${label} takes at most ${limits.images.max} ${limits.images.max === 1 ? "picture" : "pictures"}; ${at || "this"} has ${x.images.length}.`);
    x.images.forEach((img, n) => {
      const which = `${x.images.length > 1 ? `Picture ${n + 1}` : "The picture"}${at ? ` of ${at}` : ""}`;
      if (!img.alt.trim()) stop("alt_missing", `${which} needs alt text: describe it for people who cannot see it.`);
      else if (limits.alt && img.alt.length > limits.alt.max) stop("alt_too_long", `${which}'s alt text is ${figure(img.alt.length)} characters; ${label} takes ${figure(limits.alt.max)}.`);
      if (limits.images.ratio && img.width && img.height) {
        const r = img.width / img.height;
        if (r < limits.images.ratio.min || r > limits.images.ratio.max) stop("ratio", `${which} is ${ratioWords(img.width, img.height)}; ${label} takes 4:5 to 1.91:1.`);
      }
      if (img.type === "image/gif" && !limits.images.types.includes("image/gif")) advise("gif_still", `${label} does not take moving pictures: ${which.toLowerCase()} goes as a still.`);
    });
  });

  // Its network's own version (an empty one: none there), else the shared text.
  const own = post.firstComment?.versions?.[account.network];
  const commentText = (own !== undefined ? own.text : (post.firstComment?.text ?? "")).trim();
  const comment = commentText ? { text: commentText } : null;
  const commentUsed = comment ? network.measure(comment.text, account) : 0;
  if (comment) {
    if (commentUsed > limits.comment.max) stop("comment_too_long", `${label}: the first comment is ${figure(commentUsed)} characters; ${label} takes ${figure(limits.comment.max)}.`);
    if (account.cannotComment) stop("cannot_comment", `${account.cannotComment} Leave the first comment off ${label}, or put that right first.`);
    if (account.network === "instagram") advise("comment_links", "Links in Instagram comments are not clickable either.");
    // A thread's later parts are its replies already: a first comment would hang beside part 2, so it takes none.
    if (sends.length > 1 && account.route !== "manual") stop("thread_comment", `${label} gets this post as a thread, which takes no first comment: make it the thread's last part, or leave ${label}'s first comment empty.`);
  }

  if (account.network === "instagram") {
    // Across the caption and the first comment together: above 5 a warning, above 30 a stop.
    const tags = (text.match(HASHTAG)?.length ?? 0) + (comment?.text.match(HASHTAG)?.length ?? 0);
    const ats = text.match(AT_TAG)?.length ?? 0;
    if (tags > 30) stop("too_many_hashtags", `Instagram takes at most 30 hashtags${comment ? ", caption and first comment together" : ""}; this has ${tags}.`);
    else if (tags > 5) advise("many_hashtags", "Instagram is reported to show at most 5 hashtags a post, comment included.");
    if (ats > 20) stop("too_many_tags", `Instagram takes at most 20 @ tags; this has ${ats}.`);
  }

  // Said, never a stop. By hand, the person tags in the app.
  const mentions = account.route === "manual" ? null : mentionAdvice(text, account.network);
  if (mentions) advise("mention_plain", mentions);

  const title = (post.title ?? "").trim();
  const titled = limits.title && !(account.network === "tiktok" && !images.length) ? limits.title : null;
  if (titled?.required && !title) stop("title_missing", `${label} needs a title: give the post one.`);
  if (titled && title.length > titled.max) stop("title_too_long", `${label}: the title is ${figure(title.length)} characters; ${label} takes ${figure(titled.max)}.`);
  const place = limits.place ? (account.place?.trim() ?? "") : "";
  const placeOptional = !!(account.service && reachOf(account.service, account.network)?.placeOptional);
  if (limits.place && !place) {
    const what = limits.place === "board" ? "a board" : "a subreddit";
    if (placeOptional) advise("place_default", `No ${limits.place === "board" ? "board" : "subreddit"} is named for ${account.handle}: ${SERVICES[account.service!].name} uses the account's ${limits.place === "board" ? "first board" : "default subreddit"}. Name one on Social accounts.`);
    else stop("place_missing", `${label} needs ${what}: ${limits.place === "board" ? "choose" : "name"} one for ${account.handle} on Social accounts.`);
  }
  // Under pictures, a Telegram message's words are a caption with a lower limit.
  if (account.network === "telegram" && (images.length || draftVideo) && used > TELEGRAM_CAPTION_MAX) stop("caption_too_long", `Telegram: under ${draftVideo ? "a video" : "pictures"} the words are a caption of at most ${figure(TELEGRAM_CAPTION_MAX)} characters; this is ${figure(used)}.`);

  const video = draftVideo ? renderVideo(draftVideo, account, post.options ?? {}, { images: images.length, stop, advise }) : null;

  const document = draftDocument ? renderDocument(draftDocument, account, post.options ?? {}, { mixed: images.length > 0 || !!draftVideo, stop }) : null;

  // TikTok's Content Sharing Guidelines: who sees it is the person's own choice, with no default, and the person must
  // see the post and agree to it as shown, which its services send as consent. Until it is chosen the line is a stop.
  const tiktokLevel = account.network === "tiktok" && account.route !== "manual" ? (TIKTOK_PRIVACY[post.options?.tiktok?.privacy as TikTokPrivacy] ?? null) : null;
  if (account.network === "tiktok" && account.route !== "manual") {
    if (!tiktokLevel) stop("tiktok_privacy", TIKTOK_CHOOSE);
    else if (account.service) advise("tiktok_consent", `Releasing it to TikTok says you saw this post and agree to it going there as shown, seen by ${tiktokLevel.words}, with TikTok's Music Usage Confirmation.`);
  }

  // Part of what they release.
  const chosenReplies = account.network === "x" ? (post.options?.x?.replies ?? "everyone") : "everyone";
  const replies = chosenReplies !== "everyone" && account.route !== "manual" ? chosenReplies : null;
  if (chosenReplies !== "everyone") {
    if (account.route === "manual") advise("replies_by_hand", `Set who can reply in X when you post it: ${X_REPLY_WORDS[chosenReplies]}.`);
    else if (account.service && !reachOf(account.service, "x")?.replies) stop("replies_not_set", `${SERVICES[account.service].name} cannot set who can reply on X: choose Everyone, or post this one by hand.`);
  }

  // What it cannot do there is said plainly.
  if (account.service) {
    const reach = reachOf(account.service, account.network);
    const name = SERVICES[account.service].name;
    if (!reach) stop("service_reach", `${name} does not reach ${label}.`);
    else {
      if (reach.gap) stop("service_gap", reach.gap);
      const most = Math.max(...sends.map((x) => x.images.length));
      if (most > reach.pictures && most <= limits.images.max) stop("service_pictures", reach.pictures === 0 ? `${name} takes no pictures to ${label}.` : `${name} takes at most ${reach.pictures} ${reach.pictures === 1 ? "picture" : "pictures"} to ${label}; this has ${most}.`);
      if (sends.length > 1 && reach.thread !== true) stop("service_thread", `${name} cannot post a thread to ${label}${reach.thread ? `: ${reach.thread}` : ""}. Leave ${label} out, or post it there by hand.`);
      if (!reach.text && !images.length && !draftVideo && !draftDocument && !limits.images.required) stop("service_words_alone", `${name} does not post words alone to ${label}: add a picture.`);
      if (comment && !reach.comment) stop("service_comment", `${name} does not post a first comment on ${label}: leave it off ${label}.`);
      if (reach.advice) advise("service_note", reach.advice);
    }
  }

  return {
    rendition: { network: account.network, text, images: sends[0]!.images.slice(0, limits.images.max), ...(sends.length > 1 ? { parts: sends.slice(1).map((x) => ({ text: x.text, images: x.images.slice(0, limits.images.max) })) } : {}), card, link: link?.url ?? null, langs: post.langs ?? [], comment, ...(titled && title ? { title } : {}), ...(place ? { place } : {}), ...(video ? { video } : {}), ...(document ? { document } : {}), ...(tiktokLevel ? { privacy: tiktokLevel.level } : {}), ...(replies ? { replies } : {}) },
    commentLength: comment ? { used: commentUsed, max: limits.comment.max } : null,
    findings,
    signed,
    length: { used, max: limits.text.max },
    lengths,
  };
}

type Say = (code: string, words: string) => void;

/**
 * LinkedIn alone takes it, with a title, and only through a route that can send one. Everything else is a stop before
 * anything is released.
 */
function renderDocument(d: DraftDocument, account: AccountForRender, options: NetworkOptions, ctx: { mixed: boolean; stop: Say }): RenditionDocument | null {
  const { stop } = ctx;
  const label = NETWORKS[account.network].label;
  if (ctx.mixed) stop("document_mixed", DOCUMENT_REFUSE.alone);
  if (account.network !== "linkedin" && account.network !== "other") {
    stop("document_not_taken", DOCUMENT_REFUSE.network(label));
    return null;
  }
  const title = (options.linkedin?.document_title ?? "").trim();
  if (account.network === "linkedin") {
    if (!title) stop("document_title_missing", DOCUMENT_REFUSE.titleMissing);
    if (title.length > DOCUMENT_TITLE_MAX) stop("document_title_too_long", DOCUMENT_REFUSE.titleLong);
    if (account.route !== "manual" && account.service && !SENDS_PDF.includes(account.service)) stop("service_document", DOCUMENT_REFUSE.service(SERVICES[account.service].name, label));
  }
  return { documentId: d.id, name: d.name, bytes: d.bytes, pages: d.pages, sha256: d.sha256, title: title || d.name };
}

/** A line posted by hand is held to the network's own limits only. */
function renderVideo(v: DraftVideo, account: AccountForRender, options: NetworkOptions, ctx: { images: number; stop: Say; advise: Say }): RenditionVideo | null {
  const { stop, advise } = ctx;
  const label = NETWORKS[account.network].label;
  const base = { videoId: v.id, bytes: v.bytes, durationMs: v.durationMs, width: v.width, height: v.height, coverImageId: v.coverImageId, coverAtMs: v.coverAtMs };
  if (ctx.images) stop("pictures_and_video", "A post carries pictures or one video, not both: remove the pictures or the video.");
  // Nothing is known of what it takes.
  if (account.network === "other") return { ...base, alt: v.alt, way: "post" };
  const hand = account.route === "manual";
  const service = hand ? null : (account.service ?? null);
  const nv = videoOf(account.network, service);
  // By hand where Growth knows no limits for the network: nothing is held to.
  if (!nv && hand) return { ...base, alt: "", way: "post" };
  if (!nv) {
    stop("video_not_taken", `${label} takes no video from ${HEAD.name}. Leave ${label} out of this post, or make a post of words for it.`);
    return null;
  }
  if (!hand && service && reachOf(service, account.network)?.video === false) stop("service_video", `${SERVICES[service].name} does not post video to ${label}: post it there by hand, or leave ${label} out.`);
  if (!hand && !service && account.route === "direct" && account.network !== "bluesky" && account.network !== "mastodon")
    stop("direct_video", `Video goes to ${label} through the company's posting service, and this account is connected to ${label} directly: post it by hand, or add the account through the posting service on Social accounts.`);
  const facts = { durationMs: v.durationMs, width: v.width, height: v.height };
  const way = wayOf(account.network, nv, options, facts);
  const rule = nv.rules[way]!;
  const own = account.network === "mastodon" ? (account.limits as AccountLimits | undefined)?.videoBytes : undefined;
  const maxBytes = own ?? rule.maxBytes;
  const what = nv.ways.length > 1 ? WAY_WORDS[way] : "videos";
  // The first way out.
  const other = nv.ways.find((w) => w !== way && nv.rules[w] && v.bytes <= nv.rules[w]!.maxBytes && v.durationMs >= nv.rules[w]!.minSeconds * 1000 && (nv.rules[w]!.maxSeconds === null || v.durationMs <= nv.rules[w]!.maxSeconds! * 1000) && (!nv.rules[w]!.ratio || (v.width / v.height >= nv.rules[w]!.ratio!.min && v.width / v.height <= nv.rules[w]!.ratio!.max)));
  const out = (fix: string) => `${other ? `Choose ${WAY_LABELS[other]} for ${label}, leave ${label} out, ` : `Leave ${label} out, `}or ${fix}.`;
  if (v.bytes > maxBytes) stop("video_too_big", `${own ? `${label}: the account's server takes videos` : `${label} takes ${what}`} up to ${sizeWords(maxBytes)}: this one is ${sizeWords(v.bytes)}. ${out("use a smaller file")}`);
  if (rule.minBytes && v.bytes < rule.minBytes) stop("video_too_small", `${label} takes ${what} of at least ${sizeWords(rule.minBytes)}: this one is ${sizeWords(v.bytes)}. ${out("use a longer video")}`);
  if (rule.maxSeconds !== null && v.durationMs > rule.maxSeconds * 1000) stop("video_too_long", `${label} takes ${what} up to ${lengthWords(rule.maxSeconds * 1000)}: this video is ${lengthWords(v.durationMs)}. ${out("use a shorter video")}`);
  if (v.durationMs < rule.minSeconds * 1000) stop("video_too_short", `${label} takes ${what} of at least ${rule.minSeconds} seconds: this video is ${lengthWords(v.durationMs)}. ${out("use a longer video")}`);
  if (rule.ratio && (v.width / v.height < rule.ratio.min || v.width / v.height > rule.ratio.max)) stop("video_shape", `${label} takes ${what} ${rule.ratio.words}: this video is ${v.width} by ${v.height}. ${out("use an upright video")}`);
  // The server refuses a video past either.
  const server = account.network === "mastodon" ? (account.limits as AccountLimits | undefined) : undefined;
  if (server?.videoPixels && v.width * v.height > server.videoPixels) stop("video_pixels", `${label}: the account's server takes videos of up to ${(server.videoPixels / 1e6).toFixed(1)} million pixels a frame: this one is ${v.width} by ${v.height}. Leave ${label} out, or use a smaller video.`);
  if (server?.videoFrameRate && v.frameRate && v.frameRate > server.videoFrameRate + 0.01) stop("video_frame_rate", `${label}: the account's server takes videos of up to ${server.videoFrameRate} frames a second: this one runs at ${Math.round(v.frameRate)}. Leave ${label} out, or export it at a lower frame rate.`);
  // A codec it does not take (X: H.264 only), an index at the end where it needs it at the front (Instagram). A service
  // that re-encodes is asked to, only then; any other route stops. By hand, the network's own app takes the file as it
  // is.
  const misfit = hand ? [] : [nv.codecs && v.codec && !nv.codecs.includes(v.codec) ? "codec" : null, nv.faststart && v.faststart === false ? "faststart" : null].filter((x): x is string => !!x);
  const process = misfit.length > 0 && !!service && REENCODES.includes(service);
  if (!process && misfit.includes("codec")) stop("video_codec", `${label} takes H.264 video only: this one is ${codecName(v.codec!)}. Leave ${label} out, or export it as H.264 (MP4).`);
  if (!process && misfit.includes("faststart")) stop("video_faststart", `${label} takes a video only with its index at the front of the file ("fast start"), and this one has it at the end. Leave ${label} out, or export it again with fast start (web optimised) on.`);
  const alt = nv.alt === null ? "" : v.alt;
  if (nv.alt !== null && v.alt.length > nv.alt) stop("video_alt_too_long", `${label}: the video's alt text is ${figure(v.alt.length)} characters; ${label} takes ${figure(nv.alt)}.`);
  if (way === "story") advise("story_words", `A story shows for 24 hours, without its words: the text is not posted on ${label}.`);
  if (account.network === "instagram" && way === "reel" && v.width > v.height) advise("reel_shape", "Instagram shows reels upright (9:16): this video is wider than it is tall, so it shows with bars.");
  const short = account.network === "youtube" && isShort(facts);
  if (short) advise("youtube_short", "It goes to YouTube as a Short: upright or square, and at most 3 minutes.");
  return {
    ...base,
    alt,
    way,
    ...(account.network === "instagram" && way === "reel" ? { inFeed: options.instagram?.in_feed !== false } : {}),
    ...(account.network === "youtube" ? { privacy: options.youtube?.privacy ?? "public", short } : {}),
    ...(process ? { process: true } : {}),
  };
}
