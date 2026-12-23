export type {
  ConversationDetail,
  ConversationSummary,
  MessageView,
  StaffWorkspace,
  ConversationStatus,
} from "../domain/types";
export type { ConversationChannel, ConversationSort, UpdatedWithin } from "../domain/conversation-list";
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
export type { EmbedAppearance, EmbedSettingsView } from "../embed/types";
export type {
  CulpeoOverview,
  OverviewPeriod,
  OverviewQueue,
} from "../domain/overview";
export type { SlackInboxSettingsView } from "../slack/settings";
export type { SlackConnectionView } from "../slack/connection";
export type { WhatsAppConnectionView } from "../whatsapp/connection";
export type { ChannelsOverview, ChannelView, WhatsAppLine } from "../domain/channels";
