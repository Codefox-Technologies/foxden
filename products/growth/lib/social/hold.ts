import type { Refused } from "@/lib/access/manage";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { holdOn, type Via } from "@/lib/outward/hold";
import { HEAD } from "@/lib/brand/head";

/**
 * On a screen, a manager releases a company post (a member's press asks), and only its owner a person's own. Through
 * a tool, an ask while the hold is on; off, released as on a screen. A post with a LinkedIn target is always an ask
 * through a tool (its terms: an app must not automate posting). Stopping is never held.
 */

export type PostRight = "release" | "ask";

export const POST_RIGHT_REFUSE = {
  ownersOnly: "Only its owner publishes a person's own post. Duplicate it as the company's to post it there.",
  agentOwn: "An assistant may ask for a person's own post to be published; while the hold is off only its owner's own assistant publishes it.",
} as const;

export function postRightOf(input: { by: Pick<User, "id" | "kind" | "role">; ownerId: string | null; via: Via; hold: boolean; linkedin: boolean }): PostRight | Refused {
  const { by, ownerId, via, hold, linkedin } = input;
  const agent = by.kind === "agent";
  const tool = via === "tool" || agent;
  if (ownerId) {
    if (!tool) return by.id === ownerId ? "release" : { error: POST_RIGHT_REFUSE.ownersOnly };
    if (hold || linkedin) return "ask";
    return by.id === ownerId && !agent ? "release" : { error: agent ? POST_RIGHT_REFUSE.agentOwn : POST_RIGHT_REFUSE.ownersOnly };
  }
  const manager = !agent && canManage(by);
  if (!tool) return manager ? "release" : "ask";
  if (hold || linkedin) return "ask";
  return agent || manager ? "release" : "ask";
}

/**
 * LinkedIn's terms; and TikTok's posting rules ask that the person saw the post and agreed to it before it goes,
 * whichever service carries it.
 */
export const PERSON_RELEASES: readonly string[] = ["linkedin", "tiktok"];

/**
 * `networks` are the ones it sends to: a post posted only by hand sends nothing out of Growth, so the hold has
 * nothing to hold.
 */
export async function postRight(dbx: DbOrTx, by: User, post: { ownerId: string | null; networks: readonly string[]; byHandOnly?: boolean }, via: Via): Promise<PostRight | Refused> {
  return postRightOf({ by, ownerId: post.ownerId, via, hold: post.byHandOnly ? false : await holdOn(dbx), linkedin: post.networks.some((n) => PERSON_RELEASES.includes(n)) });
}

export const DECIDER_REFUSE = {
  company: `Only a person who can manage ${HEAD.name} releases a company post that waits, or sends it back, on its page.`,
  own: "Only its owner releases their own post that waits, or sends it back, on its page.",
} as const;
