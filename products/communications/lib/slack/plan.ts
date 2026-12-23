export type SlackContentLevel = "full" | "metadata";
type ThreadReason = "new" | "handoff" | "reopened";

export type SlackChange =
  | { change: "visitor_message"; messageId: string; isNew: boolean; reopened: boolean }
  | { change: "handoff"; auditId: string; reason: string; messageId: string | null }
  | { change: "agent_message"; messageId: string }
  | { change: "still_waiting"; messageId: string; reason: string | null }
  | { change: "staff_message"; messageId: string; note: boolean }
  // Status, assignee, a takeover or a return to the agent: what the card shows changed.
  | { change: "updated"; auditId: string; resolved: boolean };

export type AppKind = "thread_open" | "transcript" | "message" | "note" | "handoff" | "resolved" | "reopened" | "card" | "refusal";

/**
 * It posts at `metadata` as well as `full`: withholding "your reply was not sent" would be worse at the level
 * that shares less.
 */
export type RelayNoticeCode =
  // From the reply plan (lib/slack/reply.ts).
  | "replies_off" | "has_files" | "empty" | "too_long"
  // From resolving the author (lib/slack/identity.ts).
  | "foreign_workspace" | "bot" | "no_email" | "no_account" | "profile_unavailable"
  // Decided against current rows when the reply is processed.
  | "owned" | "late" | "mention" | "edit" | "delete"
  // The channel would not carry it (a closed WhatsApp window, email switched off), or passing it on kept failing.
  | "cannot_send" | "failed";

/** These names come back on clicks on cards posted before an upgrade, so a value is added, never renamed. */
export type SlackClickAction = "take_over" | "assign_me" | "return_to_agent" | "resolve";

/** `open` is a link rather than an intent; Slack still sends a payload for it, which is acknowledged and ignored. */
export type CardButton = SlackClickAction | "open";

export type ClickRefusalCode =
  // Who pressed it (lib/slack/identity.ts's own refusals, every one of which a click can reach).
  | "foreign_workspace" | "bot" | "no_email" | "no_account" | "profile_unavailable"
  // The conversation moved on since the card was drawn.
  | "mine" | "resolved" | "with_agent" | "not_auto" | "gone";

export type RelayNotice = {
  code: RelayNoticeCode;
  /** The Slack member this answers, mentioned so Slack notifies them on a phone. */
  slackUserId: string;
  /** Slack's stamp of the message it answers, which is what the lateness line is measured from. */
  ts?: string | null;
};

/** Ids and codes only (spec §5.2): every word is read from current rows when the delivery is sent. */
export type AppRef = { messageId?: string | null; auditId?: string; reason?: string | null; mention?: boolean; stillWaiting?: boolean; throughMessageId?: string | null; notice?: RelayNotice };

type PlannedDelivery = { kind: AppKind; channelKey: string; ref: AppRef; dedupeKey: string | null; opens?: { reason: ThreadReason; messageId: string | null } };

export type AppPlanContext = {
  content: SlackContentLevel;
  /** The inbox's channel, where a new thread opens. */
  channelId: string;
  /** The conversation's thread in the connected workspace, if one is open or opening. */
  thread: { channelId: string } | null;
  /** How many messages the conversation already has, and the newest: the transcript under a new card covers them. */
  messages: number;
  latestMessageId: string | null;
};

export type PlanInput = {
  conversation: { id: string; handledBy: "agent" | "people" };
  change: SlackChange;
  app: AppPlanContext;
};

export function planSlack({ conversation, change, app }: PlanInput): PlannedDelivery[] {
  const id = conversation.id;
  const full = app.content === "full";
  const peopleHeld = conversation.handledBy === "people";
  const channelKey = app.thread?.channelId ?? app.channelId;
  const card: PlannedDelivery = { kind: "card", channelKey, ref: {}, dedupeKey: null };
  const item = (kind: AppKind, ref: AppRef, dedupeKey: string | null): PlannedDelivery => ({ kind, channelKey, ref, dedupeKey });

  // A new thread: the card (its parent, quoting the message that needs an answer) and, at full text when there is
  // more to it than that one message, "Conversation so far" directly under it.
  const open = (reason: ThreadReason, messageId: string | null, mention: boolean): PlannedDelivery[] => [
    { kind: "thread_open", channelKey, ref: { reason, messageId, mention }, dedupeKey: `thread:${id}`, opens: { reason, messageId } },
    ...(full && app.messages > 1 ? [item("transcript", { throughMessageId: app.latestMessageId }, `transcript:${id}`)] : []),
  ];

  if (!app.thread) {
    if (change.change === "handoff") return open("handoff", change.messageId, true);
    if (change.change !== "visitor_message") return [];
    if (change.isNew && peopleHeld) return open("new", change.messageId, true);
    if (change.reopened && peopleHeld) return open("reopened", change.messageId, true);
    return [];
  }

  switch (change.change) {
    case "visitor_message":
      if (change.reopened) {
        return [
          item("reopened", { messageId: change.messageId, mention: peopleHeld }, `reopened:${change.messageId}`),
          ...(full ? [item("message", { messageId: change.messageId }, `msg:${change.messageId}`)] : []),
          card,
        ];
      }
      return [full ? item("message", { messageId: change.messageId }, `msg:${change.messageId}`) : card];
    case "agent_message":
      return [full ? item("message", { messageId: change.messageId }, `msg:${change.messageId}`) : card];
    case "still_waiting":
      return [full ? item("message", { messageId: change.messageId, stillWaiting: true, reason: change.reason }, `msg:${change.messageId}`) : card];
    case "handoff":
      return [item("handoff", { auditId: change.auditId, reason: change.reason, mention: true }, `handoff:${change.auditId}`), card];
    case "staff_message":
      // A reply also takes the conversation over and assigns it, which the card shows.
      return [...(full ? [item(change.note ? "note" : "message", { messageId: change.messageId }, `msg:${change.messageId}`)] : []), card];
    case "updated":
      return [...(change.resolved ? [item("resolved", { auditId: change.auditId }, `resolved:${change.auditId}`)] : []), card];
  }
}
