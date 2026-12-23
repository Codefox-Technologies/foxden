import type { Connector } from "@/lib/connectors";
import type { AccountFace } from "@codefox/shared/contracts/people-profile.ts";
import type { InboxSource } from "@codefox/shared/notifications/inbox-http.ts";
import type { HandledBy } from "@/lib/ai/types";
import type { StaffUser } from "@/lib/auth/types";
import type { ConversationChannel } from "./conversation-list";

export type ConversationStatus = "open" | "waiting" | "resolved";
// `filename`: a file that came by email, by the name it had. A pasted image has none.
type MessageAttachment = { id: string; contentType: string; filename?: string | null };
// aiRunId and source are on staff projections only. A visitor must not learn that their answer was typed in Slack.
type MessageSource = "culpeo" | "slack";
export type MessageView = { id: string; kind: "incoming" | "outgoing" | "note"; body: string; authorName: string; agentAuthored: boolean; createdAt: string; aiRunId?: string | null; source?: MessageSource; attachments: MessageAttachment[] };
export type ConversationSummary = {
  id: string;
  inboxId: string;
  contactName: string;
  contactEmail: string | null;
  subject: string;
  preview: string;
  status: ConversationStatus;
  assigneeId: string | null;
  assigneeName: string | null;
  version: number;
  updatedAt: string;
  createdAt: string;
  // Since when a visitor has been waiting on an answer: set by the first
  // unanswered visitor message (and by a handoff), cleared by a staff or agent reply.
  waitingSince: string | null;
  handledBy: HandledBy;
  // Assigned to the viewer, holding the viewer's current reply draft, or handed
  // off by the agent and not yet picked up; never true once resolved.
  needsMe: boolean;
  channel: ConversationChannel;
  // Mirrored into a Slack thread in the connected workspace (the detail's `slack` says where).
  inSlack: boolean;
  // Staff labels, normalised and alphabetical (at most ten).
  tags: string[];
};
// Staff only: why the agent handed this conversation to people, newest first (at most 20).
type HandoffView = { reason: string; createdAt: string };
// Staff only: the conversation's Slack thread in the connected workspace, and whether Slack is up to date with it.
// `waiting` counts updates still to go; `held` means some wait for a fix (a token, a channel). Null without a thread.
export type ConversationSlackView = { channelLabel: string | null; channelUrl: string | null; state: "up_to_date" | "waiting" | "held"; waiting: number };
// `callUrl` (staff only): Cape's hand-off window for the visitor's number on a WhatsApp conversation, null on any
// other channel or with no Cape.
// `replyReachesNobody` (staff only): a mention handed over with no email address, so nothing sends the person what is
// written here (`lib/growth/handover.ts`).
export type ConversationDetail = ConversationSummary & { messages: MessageView[]; olderCursor: string | null; handoffs: HandoffView[]; slack: ConversationSlackView | null; callUrl: string | null; replyReachesNobody: boolean };
// `chatUrl` is the instance's hosted page for this inbox (`lib/domain/inboxes.ts`): built from BASE_URL on the
// server, because the browser only knows the origin it was served from.
export type InboxView = { id: string; name: string; slug: string; chatUrl: string; emailAddress: string | null; retiredAt: string | null; conversations: number };
// `face` is the signed-in operator's name, photo and profile link for the rail (`accountFace` in `lib/org.ts`), and
// `inbox` is where the bell reads (the suite's inbox in Admin while connected, else this product's own routes), decided
// on the server; only `GET /api/workspace` carries them.
export type StaffWorkspace = {
  user: StaffUser;
  organisationName: string;
  inboxes: InboxView[];
  colleagues: Pick<StaffUser, "id" | "name">[];
  /** The connectors `COMMUNICATIONS_CONNECTORS` allows here: a screen offers WhatsApp only when it is listed. */
  connectors: Connector[];
  face?: AccountFace;
  inbox?: InboxSource;
};

// `source` is optional on the row because the visitor projection never selects it — it is
// stripped for that audience anyway. A row that does not state one is a message written in
// this product, which is what the column's own default says.
export type MessageProjectionRow = Omit<MessageView, "aiRunId" | "source"> & { cursorCreatedAt: string; aiRunId: string | null; source?: MessageSource };
