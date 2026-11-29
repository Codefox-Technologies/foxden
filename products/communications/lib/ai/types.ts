export type AiMode = "off" | "draft" | "auto";
export type HandledBy = "agent" | "people";
/** "system" is a run Culpeo asked for itself, with no actor: a Slack card's summary (lib/slack/summary.ts). */
export type AiRunOrigin = "staff" | "agent" | "system";
export type AutoStatus = "active" | "suspended" | "n/a";
/** Why drafts and agent replies cannot run right now: not connected to Admin, or Admin's own answer that it would refuse (client.ts aiBlock). */
export type AiBlock = "ai_unavailable" | "admin_ai_off" | "admin_no_model" | "admin_refused";
export type AiEvaluationRecord = { id: string; ranAt: string; provider: string; model: string | null; cases: number; passed: number };
export type AiKind = "reply" | "summary";
export type AiState = "queued" | "running" | "ready" | "needs_review" | "failed" | "stale" | "dismissed" | "sent" | "social" | "clarify" | "converse";
export type AiPolicy = {
  inboxId: string; mode: AiMode; revision: number; providerConfigured: boolean;
  /** Where AI runs: Codefox Admin's gateway, or nowhere (lib/ai/config.ts). */
  aiSource: "admin" | "off";
  /** Admin → AI, where Culpeo's model, limits and evaluated models are set; null unless Admin is connected and its origin known. */
  adminUsageUrl: string | null;
  /** What stops Draft and Auto now (reasons.ts AI_BLOCKED_WORDS says it), or null when nothing is known to. */
  aiBlocked: AiBlock | null;
  agentName: string; handoffMessage: string; autoDailyLimit: number; autoConversationGuard: number; autoUsedToday: number; autoStatus: AutoStatus; evaluationWindowDays: number; evaluation: AiEvaluationRecord | null;
  socialReply: boolean; socialLine: string; clarifyOnce: boolean; answerAfterHandoff: boolean; stillWaitingLine: string; closerLine: string; conversational: boolean;
};
export type AiCitation = { chunkId: string; versionId: string; title: string; versionNumber: number; page: number | null; quote: string };
export type AiRunView = { id: string; origin: AiRunOrigin; requesterId: string | null; requesterName: string | null; conversationId: string; kind: AiKind; state: AiState; body: string | null; citations: AiCitation[]; messageIds: string[]; reason: string | null; usable: boolean; createdAt: string; completedAt: string | null };
export type AiRunRow = {
  id: string; inbox_id: string; conversation_id: string; actor_user_id: string | null; request_id: string;
  kind: AiKind; origin: AiRunOrigin; state: AiState; conversation_version: number; policy_revision: number; knowledge_revision: number;
  body: string | null; citations: AiCitation[]; message_ids: string[]; reason: string | null;
  created_at: Date; started_at: Date | null; completed_at: Date | null;
};
