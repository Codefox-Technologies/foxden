import { NETWORKS } from "@/lib/social/networks";
import type { AccountLimits, NetworkId } from "@/lib/social/networks/types";
import { limitsFor } from "@/lib/social/render";

/**
 * On Bluesky and Mastodon an answer is a post, so a post's own limits hold; on LinkedIn and Facebook it is a comment.
 * Not confirmed: LinkedIn's 1,250 and Facebook's 8,000 are figures in common use, not stated on the networks' own API
 * pages. Instagram states none, so its caption's 2,200 stays.
 */
export const REPLY_SEND_BACK_MAX = 1_000;

export const COMMENT_MAX: Readonly<Partial<Record<NetworkId, number>>> = { linkedin: 1_250, facebook: 8_000 };

export function replyLimitsFor(account: { network: NetworkId; limits?: AccountLimits | Record<string, unknown> }): { max: number; maxBytes: number | null } {
  const post = limitsFor(NETWORKS[account.network], account).text;
  return { max: COMMENT_MAX[account.network] ?? post.max, maxBytes: post.maxBytes ?? null };
}
