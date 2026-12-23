import type { NoticeTone } from "@codefox/shared/notifications/inbox.ts";
import type { TopicSpec } from "@codefox/shared/notifications/inbox.ts";

export type { EmailWhen } from "@codefox/shared/notifications/email.ts";

const WHENS = ["now", "digest", "off"] as const;
const topic = (id: string, label: string, hint: string, email: "now" | "digest" | "off"): TopicSpec => ({ id, label, hint, offers: WHENS, defaults: { inbox: true, email } });

export const TOPIC_SPECS = [
  topic("mention", "Mentions", "Someone @mentions you.", "now"),
  topic("mention-ai", "Mentions made by an AI", "An AI, such as Claude writing for someone, @mentions you.", "now"),
  topic("reply", "Replies", "A reply in a thread you are in.", "digest"),
  topic("proposal", "Suggestions", "A suggestion waiting for your review, and what happened to yours.", "digest"),
  topic("watch", "Pages you watch", "Changes and new threads on what you watch, one entry per page until you read it.", "digest"),
  topic("clash", "Clashes", "Your unsaved edits clash with a new version, or a page you edit could not save.", "digest"),
  topic("share", "Shared with you", "A colleague shares a page with you, or adds you to a space.", "digest"),
  topic("credential", "Credentials found", "A version you wrote, or one in a space you manage, holds what looks like a password or key.", "now"),
  topic("room", "Room activity", "Someone opens a room you own, reads it, asks a question, or asks to be let in.", "now"),
  topic("other", "Other news", "A report from an interactive page.", "off"),
] as const satisfies readonly TopicSpec[];

export type Topic = (typeof TOPIC_SPECS)[number]["id"];
export const TOPICS = TOPIC_SPECS.map((t) => t.id);

/**
 * A room's kinds (`room.*`) and a gate's (`gate.*`) are `room`, by prefix; a kind nobody chose about is
 * `other`.
 */
const KIND_TOPICS = {
  "comment.mention": "mention",
  "page.mention": "mention",
  "comment.reply": "reply",
  "proposal.opened": "proposal",
  "proposal.decided": "proposal",
  /** What waits for you to review, once a period (lib/waiting/summary.ts): suggestions' topic, so their choices hold. */
  "waiting.summary": "proposal",
  /** A page you watch changed (one entry per page until you read it). */
  "watch.changed": "watch",
  "watch.thread": "watch",
  "clash.opened": "clash",
  "clash.unsaved": "clash",
  "share.received": "share",
  "share.mail-failed": "share",
  /** A manager added you to a space, or changed what you can do in it (lib/spaces/write.ts). */
  "space.added": "share",
  "space.right-changed": "share",
  /** A manager archived, restored or deleted a space you are in (lib/spaces/lifecycle.ts, 0094). */
  "space.archived": "share",
  "space.restored": "share",
  "space.deleted": "share",
  "credential.flagged": "credential",
} as const satisfies Record<string, Topic>;

export function topicOf(kind: string): Topic {
  if (kind.startsWith("room.") || kind.startsWith("gate.")) return "room";
  return (KIND_TOPICS as Record<string, Topic>)[kind] ?? "other";
}

/** How a notice reads in the bell: by its kind where that is the news (a question, a decision), else by its topic. */
const KIND_TONE: Record<string, NoticeTone> = {
  "room.reading": "success",
  "room.question": "warning",
  "room.invitation-failed": "danger",
  "share.mail-failed": "danger",
  "gate.approval": "warning",
  "proposal.decided": "success",
  "waiting.summary": "warning",
  "space.restored": "success",
  "space.deleted": "warning",
  "space.access-requested": "warning",
  "gate.accepted": "success",
  "gate.verified": "success",
};
const TOPIC_TONE: Partial<Record<Topic, NoticeTone>> = { mention: "accent", "mention-ai": "accent", proposal: "accent", clash: "warning", share: "accent", credential: "danger", room: "accent" };

export const toneOf = (kind: string): NoticeTone => KIND_TONE[kind] ?? TOPIC_TONE[topicOf(kind)] ?? "neutral";
