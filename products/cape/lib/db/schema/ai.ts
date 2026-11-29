import { bigserial, boolean, index, integer, jsonb, numeric, pgTable, text, timestamp, unique } from "drizzle-orm/pg-core";

/** Transcripts and the pipeline that makes them (plan 05 A1) — SQL 0040 is normative. */

/** One per tenant; no row is off. What Cape does with calls only — the models, keys, prices and limits are Codefox Admin's (0083). */
export const aiPolicies = pgTable("ai_policies", {
  tenantId: text("tenant_id").primaryKey(),
  transcribe: boolean("transcribe").notNull().default(false),
  summarise: boolean("summarise").notNull().default(false),
  redact: boolean("redact").notNull().default(true),
  languages: text("languages").array().notNull().default(["en"]),
  /** 0084: words and names to expect (Settings → AI), sent with each transcription as its vocabulary hint. */
  vocabulary: text("vocabulary").array().notNull().default([]),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One per recording segment, written in the import's decision: queued, or excluded with its reason. */
export const callAi = pgTable("call_ai", {
  segmentId: text("segment_id").primaryKey(),
  interactionId: text("interaction_id").notNull(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  ownershipGeneration: integer("ownership_generation").notNull().default(1),
  owner: text("owner").notNull().default("cape"), // 'cape' | 'external'
  state: text("state").notNull(), // 'queued' | 'transcribing' | 'analysing' | 'ready' | 'excluded' | 'failed'
  excludedReason: text("excluded_reason"),
  failureCode: text("failure_code"),
  jobId: text("job_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("call_ai_interaction_idx").on(t.interactionId)]);

/** One utterance: offsets into the stored file (so the player needs no anchor), its text redacted before storage. */
export interface Utterance { startMs: number; endMs: number; text: string; lang: string; confidence: number | null }
/** A lane: channel 1 is the customer, channel 2 all the customer heard (the agent and anyone joined later). */
export interface TranscriptChannel { channel: 1 | 2; role: "customer" | "agent"; utterances: Utterance[] }

export const transcripts = pgTable("transcripts", {
  id: text("id").primaryKey(), // trn_
  segmentId: text("segment_id").notNull(),
  interactionId: text("interaction_id").notNull(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  revision: integer("revision").notNull(),
  ownershipGeneration: integer("ownership_generation").notNull(),
  sttRoute: text("stt_route").notNull(),
  sttModel: text("stt_model").notNull(),
  languageSpans: jsonb("language_spans").$type<{ channel: number; lang: string; ms: number }[]>().notNull().default([]),
  channels: jsonb("channels").$type<TranscriptChannel[]>(),
  redactions: jsonb("redactions").$type<Record<string, number>>().notNull().default({}),
  audioSha256: text("audio_sha256").notNull(),
  holdCutMs: integer("hold_cut_ms").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedReason: text("deleted_reason"),
}, t => [unique("transcripts_segment_revision").on(t.segmentId, t.revision)]);

export const aiUsage = pgTable("ai_usage", {
  id: bigserial("id", { mode: "bigint" }).primaryKey(),
  tenantId: text("tenant_id").notNull(),
  interactionId: text("interaction_id"),
  segmentId: text("segment_id"),
  jobId: text("job_id"),
  kind: text("kind").notNull(), // 'stt' | 'llm'
  route: text("route").notNull(),
  model: text("model").notNull(),
  audioMs: integer("audio_ms"),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  /**
   * Cape's own estimate, from before 0083 — NULL since: Codefox Admin prices every request (its `llm_usage`), and Cape
   * keeps no prices. A row is now what Admin answered for a call, and with which model, for the call's own audit.
   */
  costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
  /** 0044: `billed` or `at_most`, on the rows Cape priced before 0083; NULL since. */
  costBasis: text("cost_basis"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

export const aiNeverSend = pgTable("ai_never_send", {
  id: text("id").primaryKey(), // ans_
  tenantId: text("tenant_id").notNull(),
  e164: text("e164").notNull(),
  reason: text("reason"),
  addedBy: text("added_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Plan 05 A2 (0052): one per transcript revision — the summary, the outcome hint and its confidence, the follow-up and
 * flags. Text until deleted (D18), like its transcript. */
export const callAnalyses = pgTable("call_analyses", {
  id: text("id").primaryKey(), // ana_
  segmentId: text("segment_id").notNull(),
  interactionId: text("interaction_id").notNull(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  transcriptId: text("transcript_id").notNull(),
  transcriptRevision: integer("transcript_revision").notNull(),
  ownershipGeneration: integer("ownership_generation").notNull(),
  llmRoute: text("llm_route").notNull(),
  model: text("model").notNull(),
  promptVersion: text("prompt_version").notNull(),
  outcomeSet: text("outcome_set").notNull(),
  summary: jsonb("summary").$type<string[]>(),
  suggestedOutcome: text("suggested_outcome"),
  outcomeConfidence: numeric("outcome_confidence", { precision: 4, scale: 3 }),
  followUp: text("follow_up"),
  flags: text("flags").array().notNull().default([]),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  deletedReason: text("deleted_reason"),
});

/** Plan 05 A2 (0052): the §2.5 gate. Empty is hint only; written only by `scripts/ai-eval/outcome-acceptance.ts`. */
export const outcomePrefillGates = pgTable("outcome_prefill_gates", {
  id: text("id").primaryKey(), // opg_
  tenantId: text("tenant_id").notNull(),
  outcomeSetVersion: text("outcome_set_version").notNull(),
  outcome: text("outcome").notNull(),
  model: text("model").notNull(),
  promptVersion: text("prompt_version").notNull(),
  acceptanceReportId: text("acceptance_report_id").notNull(),
  report: jsonb("report").$type<Record<string, unknown>>().notNull(),
  passedAt: timestamp("passed_at", { withTimezone: true }).notNull().defaultNow(),
  approvedBy: text("approved_by").notNull(),
});

/** Plan 05 A4 (0052): a lead's blind label of a call's outcome, from the transcript alone. */
export const outcomeLabels = pgTable("outcome_labels", {
  id: text("id").primaryKey(), // olb_
  tenantId: text("tenant_id").notNull(),
  interactionId: text("interaction_id").notNull(),
  segmentId: text("segment_id").notNull(),
  transcriptId: text("transcript_id").notNull(),
  outcomeSetVersion: text("outcome_set_version").notNull(),
  outcome: text("outcome").notNull(),
  labelledBy: text("labelled_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
