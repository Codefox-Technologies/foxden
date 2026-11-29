export type {
  ConversationDetail,
  ConversationSummary,
  MessageAttachment,
  MessageView,
  StaffWorkspace,
  ConversationStatus,
} from "../domain/types";
export type { ConversationChannel, ConversationSort, UpdatedWithin, WaitingOver } from "../domain/conversation-list";
import type { getVisitorConversation } from "../domain/visitor";
export type VisitorConversation = Awaited<
  ReturnType<typeof getVisitorConversation>
>;
export type {
  KnowledgeAudience,
  KnowledgeChunk,
  KnowledgePassage,
  KnowledgeSource,
  KnowledgeSourceSummary,
  KnowledgeVersion,
  KnowledgeVersionEvent,
} from "../knowledge/types";

export type { AiKind, AiPolicy, AiRunView } from "../ai/types";
export type { EmbedAppearance, EmbedSettingsView, LauncherAppearance } from "../embed/types";
export type { AgentStats, PeopleOverview, PersonStats } from "../domain/people";
export type {
  CulpeoOverview,
  OverviewChannel,
  OverviewPeriod,
  OverviewQueue,
  OverviewTeammate,
  OverviewTrendDay,
} from "../domain/overview";
export type { SlackDeliveryView, SlackInboxSettingsView } from "../slack/settings";
export type { SlackConnectionView } from "../slack/connection";
export type { SlackMember, SlackUserGroup } from "../slack/backend";
export type { WhatsAppConnectionView } from "../whatsapp/connection";
export type { ChannelsOverview, ChannelView, WhatsAppLine } from "../domain/channels";
