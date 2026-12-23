/**
 * The shapes Settings → Recording and AI and the calls screens read (plan 05 A1). Types only — browser-safe.
 *
 *   GET  /api/admin/ai-policy            → AiPolicyView
 *   PUT  /api/admin/ai-policy  AiPolicyPut → AiPolicyView | 409 { code: "backups_not_safe" | "transcription_unavailable" | "redact_off_unconfirmed"
 *                                          | "summaries_unavailable", detail? }
 *   GET  /api/admin/ai/jobs[?status=]    → { jobs: AiJobRow[] }
 *   POST /api/admin/ai/jobs/:id/retry    → { status: "queued" } | 409 { code: "not_retryable" } | 409 { code: "excluded", reason } | 404
 *   GET  /api/admin/ai/never-send        → { numbers: NeverSendRow[] }
 *   POST /api/admin/ai/never-send  { e164, reason? } → 201 { number: NeverSendRow } | 409 { code: "already_listed" } | 400
 *   DELETE /api/admin/ai/never-send/:id  → { ok: true } | 404
 *   GET  /api/calls, /api/calls/:id      → each call gains `ai: CallAiView | null` (null: no recording segment yet)
 *   GET/PATCH /api/admin/numbers, /api/admin/queue → each number and the queue gain `aiEnabled: boolean`
 *
 * All of Cape's AI runs through the Foxden Admin AI gateway (product owner): Admin chooses the models,
 * holds the keys, prices each request and sets Cape's limits. Cape's own settings are only what it does with calls —
 * whether to transcribe, redact and summarise. What Admin decides is shown here read-only, with a link to Admin. While
 * Admin isn't connected, AI is off (`lib/ai/mode.ts`).
 */
import type { CallAiState } from "./words";
import type { RecordingCapture } from "@/lib/recording/capture";

/** Why transcripts or summaries can't run now (`lib/ai/reach.ts`); the view carries the words, so a screen never composes them. */
export type ReachProblem = "not_connected" | "gateway_unreachable" | "gateway_refused" | "gateway_outdated" | "gateway_has_no_key"
  | "gateway_not_routed" | "gateway_app_disabled" | "gateway_limit_reached";

/** Whether Cape can transcribe (or summarise) right now, through Foxden Admin. */
export interface RouteReach {
  ok: boolean;
  problem: ReachProblem | null;
  /** True for a state only an operator can change: a save switching it on is refused. */
  blocking: boolean;
  /** One or two sentences: how it is reached, or why not and what to set (and where). */
  detail: string;
}

/** Transcripts or summaries as Cape runs them: through Foxden Admin, or not at all. */
export interface AiServiceView {
  /** The model it is made with now (what Admin routes Cape's tier to); null when nobody has said. */
  model: string | null;
  /** Which way it runs: through Foxden Admin, or neither. */
  via: "admin" | null;
  reach: RouteReach;
}

/** Foxden Admin's AI gateway as Cape last heard it (null when Cape isn't connected to it, and has no AI). */
export interface AiGatewayView {
  origin: string;
  /** Admin → AI, where Cape's models, limits and spend are set. */
  usageUrl: string;
  reached: boolean;
  /** Why it did not answer, in words; null when it did. */
  problem: string | null;
  /** Admin's ceilings for Cape and where it stands, and the refusal they cause now (worded); null when it did not answer. */
  limits: { enabled: boolean; dailyCallLimit: number; dailyCalls: number; monthlySpendLimitUsd: number | null; monthlySpendUsd: number;
    configured: boolean; refusal: string | null } | null;
  /** The model each of Cape's tiers routes to there, and whether Admin holds that vendor's key. */
  tiers: { tier: string; model: string; configured: boolean }[];
}

export interface AiPolicyView {
  /** `vocabulary` (0084): the words to expect, as saved — what each transcription request carries. */
  policy: { transcribe: boolean; summarise: boolean; redact: boolean; languages: string[]; vocabulary: string[] };
  /** False: no row — AI is off by default and nothing about a call leaves the server. */
  saved: boolean;
  transcription: AiServiceView;
  summaries: AiServiceView;
  gateway: AiGatewayView | null;
  /** A5's backup coupling: AI can be switched on only while recordings are backed up, or provider deletion is off. */
  gate: { canEnable: boolean; backups: { tone: "on" | "warn" | "danger" | "off"; word: string; why: string }; providerDeletion: "on" | "off"; why: string | null };
  /** 0079: what the line records — AI can only transcribe a call that was recorded (Settings → Recording and AI). */
  recording: RecordingCapture;
}

export interface AiPolicyPut {
  transcribe: boolean; redact: boolean; confirmRedactOff?: boolean; /** Stage 7c. */ summarise?: boolean;
  /** 0084: words to expect; absent keeps what is saved. */ vocabulary?: string[];
}

export interface AiJobRow {
  id: string; kind: string; status: "pending" | "running" | "done" | "failed" | "dead";
  attempts: number; maxAttempts: number;
  /** The last failure's code (`FAILURE_CODES` or a retryable one such as `route_down`); never transcript text. */
  code: string | null;
  runAt: string; createdAt: string; doneAt: string | null;
  interactionId: string | null; segmentId: string | null;
  callState: CallAiState | null;
  /** Retry is offered for `failed` and `dead`. */
  retryable: boolean;
}

export interface NeverSendRow { id: string; e164: string; reason: string | null; addedBy: string; createdAt: string }
