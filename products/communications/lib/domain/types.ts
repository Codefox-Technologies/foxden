import type { Connector } from "@/lib/connectors";
import type { AccountFace } from "@codefox/shared/contracts/people-profile.ts";
import type { HandledBy } from "@/lib/ai/types";
import type { StaffUser } from "@/lib/auth/types";
import type { ConversationChannel } from "./conversation-list";

export type ConversationStatus = "open" | "waiting" | "resolved";
export type MessageAttachment = { id: string; contentType: string };
// aiRunId and source are present on staff projections only; the visitor projection carries
// neither key. aiRunId is the run behind an agent reply or a reviewed send. `source` says
// where a staff reply was written — a visitor has no business knowing their answer was typed
// in Slack, and showing them would leak how the team works.
export type MessageSource = "culpeo" | "slack";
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
export type HandoffView = { reason: string; createdAt: string };
// Staff only: the conversation's Slack thread in the connected workspace, and whether Slack is up to date with it.
// `waiting` counts updates still to go; `held` means some wait for a fix (a token, a channel). Null without a thread.
export type ConversationSlackView = { channelLabel: string | null; channelUrl: string | null; state: "up_to_date" | "waiting" | "held"; waiting: number };
export type ConversationDetail = ConversationSummary & { messages: MessageView[]; olderCursor: string | null; handoffs: HandoffView[]; slack: ConversationSlackView | null };
// `chatUrl` is the instance's hosted page for this inbox (`lib/domain/inboxes.ts`): built from BASE_URL on the
// server, because the browser only knows the origin it was served from.
/**
 * A chat channel as every door describes it: the workspace payload, `GET /api/workspace`, `list_inboxes` and the
 * channel settings screen. `retiredAt` is set on a channel that has been turned off — it answers nobody new,
 * while the conversations it already holds stay open — and `conversations` is how many have arrived through it
 * in total, retired ones included.
 */
export type InboxView = { id: string; name: string; slug: string; chatUrl: string; retiredAt: string | null; conversations: number };
// `face` is the signed-in operator's name, photo and profile link for the rail (`accountFace` in `lib/org.ts`); only
// `GET /api/workspace` carries it.
export type StaffWorkspace = {
  user: StaffUser;
  organisationName: string;
  inboxes: InboxView[];
  colleagues: Pick<StaffUser, "id" | "name">[];
  /** The connectors `COMMUNICATIONS_CONNECTORS` allows here: a screen offers WhatsApp only when it is listed. */
  connectors: Connector[];
  face?: AccountFace;
};

// `source` is optional on the row because the visitor projection never selects it — it is
// stripped for that audience anyway. A row that does not state one is a message written in
// this product, which is what the column's own default says.
export type MessageProjectionRow = Omit<MessageView, "aiRunId" | "source"> & { cursorCreatedAt: string; aiRunId: string | null; source?: MessageSource };
