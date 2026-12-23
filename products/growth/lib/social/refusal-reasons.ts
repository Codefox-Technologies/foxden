import { NETWORKS } from "./networks";
import type { NetworkId } from "./networks/types";

/**
 * Only what each network's or service's own docs document. By the service's error code first; the network's words are
 * matched only where it gives no code. A posting service passes a network's codes through inside its message
 * (`inText`). Nothing here repeats the message: the caller adds its redacted original.
 */
interface Rule {
  /** Never shown. */
  id: string;
  /** Any network when absent (a posting service's own codes). */
  on?: readonly NetworkId[];
  codes?: readonly string[];
  /** The codes also count when they stand inside the message. */
  inText?: true;
  says?: RegExp;
  /** Used only when nothing more exact matched. */
  broad?: true;
  words: (network: string) => string;
}

const META: readonly NetworkId[] = ["facebook", "instagram"];

const duplicate = (n: string) => `${n} says this repeats a recent post. Change the words or pictures, then publish again.`;
const mediaBig = (n: string) => `${n} says a picture or video is too large. Use a smaller file, then publish again.`;
const mediaShape = (n: string) => `${n} does not take this picture or video's shape. Crop or resize it, then publish again.`;
const mediaKind = (n: string) => `${n} does not take this file type or encoding. Save it as a common picture or video format, then publish again.`;
const videoLength = (n: string) => `${n} does not take a video of this length. Trim it, then publish again.`;
const videoRates = (n: string) => `${n} does not take this video's frame rate, bit rate or sound. Export it again, then publish again.`;
const suspended = (n: string) => `${n} says the account is suspended or closed. Sign in at ${n} to see why, and appeal there if you can.`;
const restricted = (n: string) => `${n} has restricted the account for now. Sign in at ${n}, follow what it asks, and publish again once it is lifted.`;
const permission = (n: string) => `${n} says this connection lacks a permission it needs. Reconnect the account, allow everything it asks, then publish again.`;
const cap = (n: string) => `${n} says the account has reached its daily posting limit. Publish again tomorrow.`;
const spending = (n: string) => `The posting plan or credit for ${n} is used up. Add credit or wait for it to reset, then publish again.`;
const reconnect = (n: string) => `The posting service says the ${n} sign-in is no longer accepted. Reconnect the account there, then publish again.`;
const checkpoint = (n: string) => `${n} is waiting for a check on the account. Sign in at ${n}, clear it, then publish again.`;
const unconfirmed = (n: string) => `${n} says the account's email address is not confirmed. Confirm it, then publish again.`;
const noChannel = (n: string) => `${n} says this sign-in has no channel that can post. Make a channel, or connect the account that has one.`;

export const REFUSAL_RULES: readonly Rule[] = [
  { id: "facebook.duplicate", on: ["facebook"], codes: ["506"], words: duplicate },
  { id: "service.duplicate", codes: ["duplicate_content", "content_duplicate"], words: duplicate },

  { id: "linkedin.too_long", on: ["linkedin"], codes: ["FIELD_LENGTH_TOO_LONG"], words: (n) => `${n} says part of the post is too long. Shorten the words, title or alt text, then publish again.` },
  { id: "instagram.caption_too_long", on: ["instagram"], codes: ["36004/2207010"], words: (n) => `${n} says the caption is too long (at most 2,200 characters). Shorten it, then publish again.` },
  { id: "instagram.too_many_tags", on: ["instagram"], codes: ["100/2207040"], words: (n) => `${n} takes at most 20 tags of people in one post. Remove some, then publish again.` },
  { id: "mastodon.too_long", on: ["mastodon"], says: /character limit of \d+ exceeded/i, words: (n) => `${n} says the words are over the server's character limit. Shorten them, then publish again.` },

  { id: "instagram.image_too_large", on: ["instagram"], codes: ["36000/2207004"], words: (n) => `${n} takes pictures up to 8 MB. Use a smaller one, then publish again.` },
  { id: "instagram.media_kind", on: ["instagram"], codes: ["36001/2207005", "352/2207026", "100/2207023"], words: mediaKind },
  { id: "instagram.aspect_ratio", on: ["instagram"], codes: ["36003/2207009"], words: (n) => `${n} does not take a picture of this shape (between 4:5 and 1.91:1). Crop it, then publish again.` },
  { id: "instagram.carousel_count", on: ["instagram"], codes: ["100/2207028"], words: (n) => `${n} takes 2 to 10 pictures or videos in a carousel. Change how many there are, then publish again.` },
  { id: "facebook.bad_image", on: ["facebook"], codes: ["324"], words: (n) => `${n} says a picture is missing or not a valid image. Replace it, then publish again.` },
  { id: "facebook.video_too_small", on: ["facebook"], codes: ["382"], words: (n) => `${n} says the video file is too small. Use a larger file, then publish again.` },
  { id: "facebook.video_upload", on: ["facebook"], codes: ["6000"], words: (n) => `${n} could not take this video file. Export it again or use another, then publish again.` },
  { id: "bluesky.too_large", on: ["bluesky"], codes: ["PayloadTooLarge"], words: mediaBig },
  { id: "mastodon.too_many_files", on: ["mastodon"], says: /cannot attach more than \d+ files/i, words: (n) => `${n} takes at most 4 files on one post. Remove some, then publish again.` },
  { id: "mastodon.video_with_images", on: ["mastodon"], says: /cannot attach a video to a post that already contains images/i, words: (n) => `${n} does not take pictures and a video together. Keep one kind, then publish again.` },
  { id: "mastodon.not_processed", on: ["mastodon"], says: /files that have not finished processing/i, words: (n) => `${n} was still processing a file. Publish again in a minute.` },
  { id: "mastodon.media_kind", on: ["mastodon"], says: /file content type is invalid/i, words: mediaKind },
  { id: "tiktok.duration", on: ["tiktok"], codes: ["duration_check_failed"], inText: true, words: videoLength },
  { id: "tiktok.format", on: ["tiktok"], codes: ["file_format_check_failed"], inText: true, words: mediaKind },
  { id: "tiktok.picture_size", on: ["tiktok"], codes: ["picture_size_check_failed"], inText: true, words: mediaShape },
  { id: "tiktok.frame_rate", on: ["tiktok"], codes: ["frame_rate_check_failed"], inText: true, words: videoRates },
  { id: "threads.aspect_ratio", on: ["threads"], codes: ["INVALID_ASPEC_RATIO"], inText: true, words: mediaShape },
  { id: "threads.duration", on: ["threads"], codes: ["INVALID_DURATION"], inText: true, words: videoLength },
  { id: "threads.video_rates", on: ["threads"], codes: ["INVALID_BIT_RATE", "INVALID_FRAME_RATE", "INVALID_AUDIO_CHANNELS", "INVALID_AUDIO_CHANNEL_LAYOUT"], inText: true, words: videoRates },
  { id: "youtube.too_large", on: ["youtube"], codes: ["uploadTooLarge"], inText: true, words: mediaBig },
  { id: "x.video_too_long", on: ["x"], says: /not allowed to post a video longer than/i, words: (n) => `${n} does not let this account post a video this long. Trim it, then publish again.` },
  { id: "service.too_large", codes: ["payload_too_large"], words: mediaBig },
  { id: "service.media_corrupt", codes: ["media_empty_or_corrupt"], words: (n) => `${n} did not get a readable file. Replace the picture or video, then publish again.` },
  { id: "service.media_limits", codes: ["MEDIA_LIMITS"], words: (n) => `${n} says a picture or video is over its size or length limits. Use a smaller or shorter one, then publish again.` },
  { id: "google_business.photo_required", on: ["google_business"], codes: ["MEDIA_REQUIRED"], words: (n) => `${n} needs a photo on this post. Add one, then publish again.` },

  { id: "bluesky.takedown", on: ["bluesky"], codes: ["AccountTakedown"], words: suspended },
  { id: "bluesky.deactivated", on: ["bluesky"], codes: ["AccountDeactivated"], words: (n) => `${n} says the account is deactivated. Sign in at ${n} to turn it back on, then publish again.` },
  { id: "instagram.restricted", on: ["instagram"], codes: ["25/2207050"], words: restricted },
  { id: "instagram.spam_restricted", on: ["instagram"], codes: ["4/2207051"], words: (n) => `${n} flagged this as activity it restricts. Wait a day, change the post if you can, then publish again.` },
  { id: "facebook.blocked", on: ["facebook"], codes: ["368"], words: (n) => `${n} has blocked this for now under its policies. Check the Page's notices at ${n}, then publish again later.` },
  { id: "meta.checkpoint", on: META, codes: ["190/459"], words: checkpoint },
  { id: "meta.unconfirmed", on: META, codes: ["190/464"], words: unconfirmed },
  { id: "mastodon.disabled", on: ["mastodon"], says: /your login is currently disabled/i, words: (n) => `${n} says the account is suspended or disabled. Sign in to its server to see why.` },
  { id: "mastodon.unconfirmed", on: ["mastodon"], says: /missing a confirmed e-mail address/i, words: unconfirmed },
  { id: "mastodon.pending", on: ["mastodon"], says: /your login is currently pending approval/i, words: (n) => `${n} says the account is still waiting for approval. Publish again once its server approves it.` },
  { id: "youtube.suspended", on: ["youtube"], codes: ["authenticatedUserAccountSuspended", "channelSuspended", "authenticatedUserAccountClosed", "channelClosed"], inText: true, words: suspended },
  { id: "x.suspended", on: ["x"], codes: ["user-suspended", "user-deactivated"], says: /problems\/user-(suspended|deactivated)/, words: suspended },
  { id: "tiktok.banned", on: ["tiktok"], codes: ["spam_risk_user_banned_from_posting"], inText: true, words: (n) => `${n} has banned the account from new posts. Do not publish again until ${n} lifts it.` },
  { id: "tiktok.spam_text", on: ["tiktok"], codes: ["spam_risk_text"], inText: true, words: (n) => `${n} flagged the words as risky or spam. Rewrite them, then publish again.` },
  { id: "tiktok.spam", on: ["tiktok"], codes: ["spam_risk"], inText: true, words: (n) => `${n} judged this request risky. Change the post or wait a while, then publish again.` },
  { id: "service.restricted", codes: ["account_restricted"], words: restricted },
  { id: "service.suspended", codes: ["account_suspended"], words: suspended },
  { id: "service.checkpoint", codes: ["account_checkpoint_required"], words: checkpoint },
  { id: "service.unconfirmed", codes: ["unconfirmed_email"], words: unconfirmed },
  { id: "outstand.action_required", codes: ["account_action_required"], words: (n) => `${n} wants the account's owner to do something there first. Sign in at ${n}, follow what it asks, then publish again.` },

  { id: "service.reconnect", codes: ["facebook_reauth_required", "facebook_reconnect_required", "linkedin_reauth_required", "threads_reconnect_required", "account_reauth_required", "ACCOUNT_DISCONNECTED", "account_disconnected", "reconnect_required", "token_refresh_failed", "linkedin_reconnect_required", "token_expired"], words: reconnect },

  { id: "youtube.no_channel", on: ["youtube"], codes: ["youtubeSignupRequired", "authenticatedUserNotChannel"], inText: true, words: noChannel },
  { id: "youtube.supervised", on: ["youtube"], codes: ["unsupportedSupervisedAccount"], inText: true, words: (n) => `${n} does not let this kind of account post (a supervised account, for example). Connect another account.` },
  { id: "tiktok.private_only", on: ["tiktok"], codes: ["unaudited_client_can_only_post_to_private_accounts"], inText: true, words: (n) => `${n} lets the posting app post only to private accounts until ${n} has reviewed it. Make the account private, or post it by hand.` },
  { id: "zernio.not_for_posting", codes: ["account_not_enabled_for_posting", "account_read_only", "account_notification_only", "account_parked"], words: (n) => `The posting service cannot publish to this ${n} account as it is set up there. Check how it is connected at the service.` },

  { id: "meta.permission", on: META, codes: ["10", "200", "283"], words: permission },
  { id: "linkedin.access_denied", on: ["linkedin"], codes: ["ACCESS_DENIED"], words: permission },
  { id: "mastodon.scopes", on: ["mastodon"], says: /outside the authorized scopes/i, words: permission },
  { id: "youtube.permission", on: ["youtube"], codes: ["insufficientPermissions"], inText: true, words: permission },
  { id: "tiktok.scope", on: ["tiktok"], codes: ["scope_not_authorized"], inText: true, words: permission },
  { id: "x.scopes", on: ["x"], codes: ["missing-scopes"], says: /problems\/missing-scopes/, words: permission },
  { id: "x.client_forbidden", on: ["x"], codes: ["client-forbidden"], says: /problems\/client-forbidden|not enrolled or lacks required access/i, words: (n) => `${n} does not let the app behind this connection post like this. Check the app's access with ${n}, or post it by hand.` },
  { id: "service.permission", codes: ["facebook_permission_denied", "account_permission_denied", "permission_missing"], words: permission },

  { id: "instagram.post_cap", on: ["instagram"], codes: ["9/2207042"], words: (n) => `${n} says the account has reached its limit of posts made through apps in a day. Publish again tomorrow.` },
  { id: "tiktok.post_cap", on: ["tiktok"], codes: ["spam_risk_too_many_posts"], inText: true, words: cap },
  { id: "tiktok.user_cap", on: ["tiktok"], codes: ["reached_active_user_cap"], inText: true, words: (n) => `${n} says the posting app has reached its daily number of users. Publish again tomorrow, or post it by hand.` },
  { id: "tiktok.pending_cap", on: ["tiktok"], codes: ["spam_risk_too_many_pending_share"], inText: true, words: (n) => `${n} says too many uploads are waiting in its app. Post or delete them there, then publish again.` },
  { id: "youtube.upload_cap", on: ["youtube"], codes: ["uploadLimitExceeded"], inText: true, words: (n) => `${n} says the channel has reached its daily upload limit. Publish again tomorrow.` },
  { id: "youtube.quota", on: ["youtube"], codes: ["quotaExceeded"], inText: true, words: (n) => `${n} says the posting app has used its daily quota. Publish again tomorrow.` },
  { id: "x.usage_cap", on: ["x"], codes: ["usage-capped"], says: /problems\/usage-capped|monthly usage cap exceeded/i, words: (n) => `${n} says the app behind this connection has used its monthly allowance. Publish again when it resets, or raise it with ${n}.` },
  { id: "x.credits", on: ["x"], codes: ["credits-depleted", "spend-cap-reached"], says: /problems\/(credits-depleted|spend-cap-reached)|credit balance is depleted/i, words: spending },
  { id: "upload_post.daily_cap", codes: ["youtube_channel_daily_limit", "x_daily_budget_reached", "x_daily_write_limit"], words: cap },
  { id: "upload_post.scheduled_cap", codes: ["SCHEDULED_POSTS_LIMIT"], words: (n) => `The posting service's plan has too many ${n} posts waiting. Let some go out, then publish again.` },
  { id: "service.spending", codes: ["usage_limit_reached", "insufficient_balance", "payment_required", "payment_method_required"], words: spending },

  { id: "threads.link_limit", on: ["threads"], codes: ["THREADS_API__LINK_LIMIT_EXCEEDED"], inText: true, words: (n) => `${n} takes at most 5 links in one post. Remove some, then publish again.` },
  { id: "upload_post.x_links", codes: ["x_links_not_allowed"], words: (n) => `The posting service's plan does not allow links in ${n} replies. Take the link out, or add links to the plan at the service.` },

  { id: "zernio.quota", broad: true, codes: ["quota_exhausted"], words: (n) => `The posting service's shared daily allowance for ${n} is used up. Publish again tomorrow.` },
  { id: "zernio.content", broad: true, codes: ["user_content"], words: (n) => `${n} says the post breaks its limits on words or media. Check the words, pictures and video, then publish again.` },
  { id: "zernio.rejected", broad: true, codes: ["platform_rejected"], words: (n) => `${n} rejected the post under its policies. Change it, then publish again.` },
  { id: "zernio.account", broad: true, codes: ["account_issue"], words: (n) => `${n} says the account's setup stops this post, its account type for example. Check it at ${n}.` },
];

const inMessage = (detail: string, code: string): boolean => new RegExp(`(?<![\\w-])${code}(?![\\w-])`).test(detail);

/** Null for an unknown error. Never guesses past the table. */
export function refusalReason(network: NetworkId, detail: string, code?: string): { id: string; words: string } | null {
  const rules = REFUSAL_RULES.filter((r) => !r.on || r.on.includes(network));
  // A Meta code with its subcode is looked up whole first, then by the code alone.
  const byCode = (broad: boolean) => {
    for (const c of code ? [code, code.split("/")[0]!] : []) {
      const hit = rules.find((r) => !!r.broad === broad && r.codes?.includes(c));
      if (hit) return hit;
    }
    return undefined;
  };
  const rule = byCode(false) ?? rules.find((r) => r.says?.test(detail) || (r.inText && r.codes!.some((c) => inMessage(detail, c)))) ?? byCode(true);
  return rule ? { id: rule.id, words: rule.words(NETWORKS[network].label) } : null;
}

/** The sentence for a known reason, or null. */
export const refusalWords = (network: NetworkId, detail: string, code?: string): string | null => refusalReason(network, detail, code)?.words ?? null;
