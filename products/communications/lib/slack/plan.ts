import type { NoticeEvent } from "./render";

// Which deliveries a conversation change produces, given the inbox's Slack settings (spec §5.3). Pure: recordSlack
// reads the rows and inserts what this returns, inside the transaction that made the change.
//
// The webhook target (slice 1) fires at the needs_people moments of §4: an agent handoff (any reason), a new
// conversation that starts people-held (an off or draft inbox, or auto suspended), and a resolved, people-held
// conversation the visitor reopens. Nothing else leaves.
//
// The app target (slice 2) opens one thread per conversation at those same moments (or for every new conversation,
// if the inbox says so) and then mirrors the conversation into it: every message at full text, or only the card's
// state at metadata. A conversation that never needed people has no thread and posts nothing.

export type SlackDelivery = "off" | "webhook" | "app";
export type SlackContentLevel = "full" | "summary" | "metadata";
export type OpenThreadsFor = "needs_people" | "every_conversation";
export type ThreadReason = "new" | "handoff" | "reopened" | "every_conversation" | "heal";

export type SlackChange =
  | { change: "visitor_message"; messageId: string; isNew: boolean; reopened: boolean }
  | { change: "handoff"; auditId: string; reason: string; messageId: string | null }
  | { change: "agent_message"; messageId: string }
  | { change: "still_waiting"; messageId: string; reason: string | null }
  | { change: "staff_message"; messageId: string; note: boolean }
  // Status, assignee, a takeover or a return to the agent: what the card shows changed.
  | { change: "updated"; auditId: string; resolved: boolean }
  // A summary run Culpeo asked for on Slack's behalf reached a terminal state (slice 5): the card says either the
  // summary or, when it failed, what a metadata card says. Either way the "Summary on its way" line has to go.
  | { change: "summary_ready"; runId: string };

export type NoticeRef = { event: NoticeEvent; messageId: string | null; reason: string | null; auditId?: string };

export type AppKind = "thread_open" | "transcript" | "message" | "note" | "handoff" | "resolved" | "reopened" | "card" | "refusal";

/**
 * Why a message somebody typed in the thread did not reach the visitor (spec §5.4's "When it fails" column), or
 * did reach them only as a note. Posted back into the thread so the author learns it there rather than wondering.
 *
 * `refusal` is the one app delivery that is not a mirror of the conversation: it is addressed to a Slack member
 * about their own message, and it posts at `metadata` as well as `full`, because withholding "your reply was not
 * sent" would be worse at the level that shares less. The kind was already reserved by migration 0017, alongside
 * `notice`, which stays unused.
 */
export type RelayNoticeCode =
  // From the reply plan (lib/slack/reply.ts).
  | "replies_off" | "has_files" | "empty" | "too_long"
  // From resolving the author (lib/slack/identity.ts).
  | "foreign_workspace" | "bot" | "no_email" | "no_account" | "profile_unavailable"
  // Decided against current rows when the reply is processed.
  | "owned" | "late" | "mention" | "edit" | "delete";

/**
 * What a card's button asks for (spec §5.4's button table). Each is an *intent* applied to the conversation as it
 * stands when the worker reads it, never an edit of the state the card showed.
 *
 * `take_over` and `assign_me` are one intent with two labels: both call `updateConversation(assigneeId: me)`, and
 * which one a card drew depends only on who held the conversation when it was rendered.
 *
 * These names travel on the wire as `culpeo.<action>` and come back on every click, including clicks on cards
 * posted before an upgrade — so a value here is added, never renamed.
 */
export type SlackClickAction = "take_over" | "assign_me" | "return_to_agent" | "resolve";

/** `open` is a link rather than an intent; Slack still sends a payload for it, which is acknowledged and ignored. */
export type CardButton = SlackClickAction | "open";

/**
 * Why a click did nothing, in the words `clickRefusalWords` answers it with. Two groups, and the difference
 * matters to the person reading: the first says the buttons are not theirs to press, the second says the card they
 * pressed was out of date, and only the second refreshes it.
 */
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

export type PlannedDelivery =
  | { target: "webhook"; kind: "webhook_notice"; channelKey: string; ref: NoticeRef; dedupeKey: string }
  | { target: "app"; kind: AppKind; channelKey: string; ref: AppRef; dedupeKey: string | null; opens?: { reason: ThreadReason; messageId: string | null } };

export type AppPlanContext = {
  content: SlackContentLevel;
  openThreadsFor: OpenThreadsFor;
  /** The inbox's channel, where a new thread opens. */
  channelId: string;
  /** The conversation's thread in the connected workspace, if one is open or opening. */
  thread: { channelId: string } | null;
  /** How many messages the conversation already has, and the newest: the transcript under a new card covers them. */
  messages: number;
  latestMessageId: string | null;
};

export type PlanInput = {
  delivery: SlackDelivery;
  conversation: { id: string; inboxId: string; handledBy: "agent" | "people" };
  change: SlackChange;
  app?: AppPlanContext;
};

export function webhookChannelKey(inboxId: string): string {
  return `webhook:${inboxId}`;
}

export function planSlack(input: PlanInput): PlannedDelivery[] {
  if (input.delivery === "webhook") return planWebhook(input);
  if (input.delivery === "app" && input.app) return planApp(input, input.app);
  return [];
}

function planWebhook({ conversation, change }: PlanInput): PlannedDelivery[] {
  const notice = (ref: NoticeRef, dedupeKey: string): PlannedDelivery[] => [
    { target: "webhook", kind: "webhook_notice", channelKey: webhookChannelKey(conversation.inboxId), ref, dedupeKey },
  ];
  if (change.change === "handoff") {
    return notice({ event: "handoff", messageId: change.messageId, reason: change.reason, auditId: change.auditId }, `webhook:handoff:${change.auditId}`);
  }
  if (change.change !== "visitor_message") return [];
  // The agent holds it: nobody is needed yet. A handoff, if one comes, is its own change.
  if (conversation.handledBy !== "people") return [];
  if (change.isNew) return notice({ event: "new", messageId: change.messageId, reason: null }, `webhook:thread:${conversation.id}`);
  if (change.reopened) return notice({ event: "reopened", messageId: change.messageId, reason: null }, `webhook:reopened:${change.messageId}`);
  return [];
}

function planApp({ conversation, change }: PlanInput, app: AppPlanContext): PlannedDelivery[] {
  const id = conversation.id;
  const full = app.content === "full";
  const peopleHeld = conversation.handledBy === "people";
  const channelKey = app.thread?.channelId ?? app.channelId;
  const card: PlannedDelivery = { target: "app", kind: "card", channelKey, ref: {}, dedupeKey: null };
  const item = (kind: AppKind, ref: AppRef, dedupeKey: string | null): PlannedDelivery => ({ target: "app", kind, channelKey, ref, dedupeKey });

  // A new thread: the card (its parent, quoting the message that needs an answer) and, at full text when there is
  // more to it than that one message, "Conversation so far" directly under it.
  const open = (reason: ThreadReason, messageId: string | null, mention: boolean): PlannedDelivery[] => [
    { target: "app", kind: "thread_open", channelKey, ref: { reason, messageId, mention }, dedupeKey: `thread:${id}`, opens: { reason, messageId } },
    ...(full && app.messages > 1 ? [item("transcript", { throughMessageId: app.latestMessageId }, `transcript:${id}`)] : []),
  ];

  if (!app.thread) {
    if (change.change === "handoff") return open("handoff", change.messageId, true);
    if (change.change !== "visitor_message") return [];
    if (change.isNew && peopleHeld) return open("new", change.messageId, true);
    if (change.isNew && app.openThreadsFor === "every_conversation") return open("every_conversation", change.messageId, false);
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
    case "summary_ready":
      return [card];
  }
}
