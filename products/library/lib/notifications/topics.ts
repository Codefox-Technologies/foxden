/**
 * What Library tells people about, by topic (design §9): every kind of notice, the topic
 * a person's choices group it under, and §9's default for each topic until they (or their organisation's
 * admin) choose otherwise. The founder's ruling (question 7): at once for mentions, room
 * activity and a credential found; the daily digest for replies, suggestions, shares, clashes and watched
 * pages. Nothing here names an organisation's own process: each default is a person's to change.
 *
 * A person's own choice for a topic wins, then their organisation's default (an admin's, on Settings), then
 * the default here (./choices.ts, 0033).
 */

export const TOPICS = ["mention", "reply", "proposal", "watch", "clash", "share", "credential", "room"] as const;
export type Topic = (typeof TOPICS)[number];

/** When a notice is mailed: at once, in the daily digest, or never. */
export type EmailWhen = "now" | "digest" | "off";

export interface TopicChoices {
  inbox: boolean;
  email: EmailWhen;
}

/** §9's defaults, per topic. */
export const TOPIC_DEFAULTS: Record<Topic, TopicChoices> = {
  mention: { inbox: true, email: "now" },
  reply: { inbox: true, email: "digest" },
  proposal: { inbox: true, email: "digest" },
  watch: { inbox: true, email: "digest" },
  clash: { inbox: true, email: "digest" },
  share: { inbox: true, email: "digest" },
  credential: { inbox: true, email: "now" },
  room: { inbox: true, email: "now" },
};

/**
 * Every phase 3 kind (`Notice.kind`) and its topic. Phase 2's room kinds (`room.*`) and a gate's ask
 * (`gate.*`) are `room`, by prefix.
 */
export const KIND_TOPICS = {
  /** Someone @mentioned you in a comment. */
  "comment.mention": "mention",
  /** Someone @mentioned you in a page's own text. */
  "page.mention": "mention",
  /** A reply in a thread you are in. */
  "comment.reply": "reply",
  /** A suggestion waits for your review. */
  "proposal.opened": "proposal",
  /** Your suggestion was accepted, partly accepted or turned down. */
  "proposal.decided": "proposal",
  /** What waits for you to review, once a period (lib/waiting/summary.ts, 0082): suggestions' topic, so their choices hold. */
  "waiting.summary": "proposal",
  /** A page you watch changed (one entry per page per digest period). */
  "watch.changed": "watch",
  /** A new thread on a page you watch. */
  "watch.thread": "watch",
  /** Your unsaved edits clash with a write from outside. */
  "clash.opened": "clash",
  /** A page you edit could not save its session because it is in clash. */
  "clash.unsaved": "clash",
  /** A colleague shared a page with you. */
  "share.received": "share",
  /** A manager added you to a space, or changed what you can do in it (lib/spaces/write.ts). */
  "space.added": "share",
  "space.right-changed": "share",
  /** A manager archived, restored or deleted a space you are in (lib/spaces/lifecycle.ts, 0094). */
  "space.archived": "share",
  "space.restored": "share",
  "space.deleted": "share",
  /** A version you wrote, or one in a space you manage, holds a credential. */
  "credential.flagged": "credential",
} as const satisfies Record<string, Topic>;

/** The topic a kind falls under, or null for a kind nobody chooses about (always to the inbox, never mailed). */
export function topicOf(kind: string): Topic | null {
  if (kind.startsWith("room.") || kind.startsWith("gate.")) return "room";
  return (KIND_TOPICS as Record<string, Topic>)[kind] ?? null;
}
