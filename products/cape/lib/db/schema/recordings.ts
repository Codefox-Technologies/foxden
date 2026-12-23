import { boolean, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { interactions } from "./engine";

/**
 * A typed capability, per driver and per topology. A profile without an `evidenceRef` is `unknown`, which behaves as `no`: nothing is recorded in
 * production under it. Profile A mixes the customer with every later participant on channel 2 in an agent-first conference, and no channel map
 * can unmix that, so outbound pre-join is never profile A.
 */
export const recordingProfiles = pgTable("recording_profiles", {
  id: text("id").primaryKey(), // 'twilio-b-customer-leg' | 'twilio-a-conference' | 'twilio-v-voicemail' | 'asterisk-x-interleave'
  driver: text("driver").notNull(),
  label: text("label").notNull(),
  /** The exact topologies this profile is declared for; everything else is refused. */
  topologies: text("topologies").array().notNull().default([]),
  declaredChannels: integer("declared_channels").notNull(),
  channelIdentity: text("channel_identity").notNull(), // 'guaranteed' | 'join-order-derived' | 'none'
  capturesHold: text("captures_hold").notNull(), // 'yes' | 'no' | 'unknown'
  /** Whether a lead's whisper can be in the recording; `unknown` behaves as `no`. */
  capturesWhisper: text("captures_whisper").$type<"yes" | "no" | "unknown">().notNull().default("unknown"),
  pausable: text("pausable").notNull(),
  stoppable: text("stoppable").notNull(),
  captureStopMechanism: text("capture_stop_mechanism").notNull(), // 'stop' | 'permanent-pause' | 'terminate-resource'
  startBoundary: text("start_boundary").notNull(), // 'answer' | 'join' | 'first-audio'
  processingRegion: text("processing_region"),
  encryptionCompatible: text("encryption_compatible").notNull().default("unknown"),
  externalStorageCompatible: text("external_storage_compatible").notNull().default("unknown"),
  /** The real-call experiment that settled this profile. Null means unknown, which means no. */
  evidenceRef: text("evidence_ref"),
  declaredAt: timestamp("declared_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The plan must exist before any audio. `capture-refused-unverified`: when a recording refusal cannot be proved complete, the engine isolates
 * or fails closed. Quarantining the bytes that reached us is not isolation.
 */
export const recordings = pgTable(
  "recordings",
  {
    id: text("id").primaryKey(), // rec_
    interactionId: text("interaction_id").notNull().references(() => interactions.id, { onDelete: "restrict" }),
    profileId: text("profile_id").notNull().references(() => recordingProfiles.id, { onDelete: "restrict" }),
    mode: text("mode").notNull(), // 'none' | 'auto' | 'on_demand'
    policyVersion: text("policy_version").notNull(),
    noticeRequirement: text("notice_requirement").notNull(),
    noticeEvidence: jsonb("notice_evidence").$type<Record<string, unknown>[]>().notNull().default([]),
    /**
     * `notice-first` is the recommended default, and its true scope is that it prevents OUR capture, not the provider's
     * processing of live audio.
     */
    captureStartRule: text("capture_start_rule").notNull().default("notice-first"),
    capturePaths: jsonb("capture_paths").$type<string[]>().notNull().default([]),
    renditions: jsonb("renditions").$type<Record<string, unknown>[]>().notNull().default([]),
    retentionClass: text("retention_class").notNull(),
    legalHold: text("legal_hold").notNull().default("no"), // 'yes' | 'no'
    state: text("state").notNull().default("planned"), // 'planned' | 'capturing' | 'paused' | 'stopped' | 'capture-refused-unverified' | 'imported' | 'failed'
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("recordings_interaction_idx").on(t.interactionId)],
);

/**
 * One provider file, with its manifest. Hold spans are explicit because under profile A hold music is not captured, and the silence would look
 * like a fault. A segment whose channels look wrong goes to a worklist and never has its audio deleted.
 */
export const recordingSegments = pgTable(
  "recording_segments",
  {
    id: text("id").primaryKey(), // rsg_
    recordingId: text("recording_id").notNull().references(() => recordings.id, { onDelete: "restrict" }),
    profileId: text("profile_id").notNull().references(() => recordingProfiles.id, { onDelete: "restrict" }),
    declaredChannels: integer("declared_channels").notNull(),
    channelMap: jsonb("channel_map").$type<Record<string, string>>().notNull(),
    participantTimeline: jsonb("participant_timeline").$type<Record<string, unknown>[]>().notNull().default([]),
    pauseSpans: jsonb("pause_spans").$type<Record<string, unknown>[]>().notNull().default([]),
    agentSegmentId: text("agent_segment_id"),
    captureStartedAt: timestamp("capture_started_at", { withTimezone: true }),
    captureStopBoundary: text("capture_stop_boundary"),
    captureStopVerified: text("capture_stop_verified").notNull().default("unknown"), // 'yes' | 'no' | 'unknown'
    importState: text("import_state").notNull().default("pending"), // 'pending' | 'imported' | 'attribution_suspect' | 'quarantined' | 'failed'
    storageKey: text("storage_key"),
    sha256: text("sha256"),
    durationMs: integer("duration_ms"),
    /** The audio was deleted (the row, hash and manifest stay). */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedReason: text("deleted_reason"), // 'retention'
    providerDeletedAt: timestamp("provider_deleted_at", { withTimezone: true }),
    /** Recorded before each request; the pass backs off on them. */
    providerDeleteAttempts: integer("provider_delete_attempts").notNull().default(0),
    providerDeleteAttemptedAt: timestamp("provider_delete_attempted_at", { withTimezone: true }),
    /**
     * The provider's records prove this outage voicemail was routed to this instance, so its provider copy may be deleted
     * too. Null: not an outage import, or an older one.
     */
    outageRoutedHere: boolean("outage_routed_here"),
    /** Never to AI. */
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedBy: text("released_by"),
    releaseReason: text("release_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("recording_segments_recording_idx").on(t.recordingId)],
);

/**
 * A pause of a call's recording for sensitive details. Only `verified` (the provider's read-back) is ever shown as "Recording paused". Closed
 * only by a person's Resume or the call ending, never a timer. The file columns are where the import found the gap.
 */
export const recordingPauses = pgTable("recording_pauses", {
  id: text("id").primaryKey(), // rps_
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  interactionId: text("interaction_id").notNull(),
  recordingId: text("recording_id").notNull(),
  segmentId: text("segment_id").notNull(),
  pauseUserId: text("pause_user_id").notNull(),
  pauseAgentSessionId: text("pause_agent_session_id").notNull(),
  pauseRequestedAt: timestamp("pause_requested_at", { withTimezone: true }).notNull().defaultNow(),
  pauseCommandId: text("pause_command_id").notNull(),
  /** When the current pause command was asked for, its 5 s run from here (Pause again restarts them). */
  pauseAskedAt: timestamp("pause_asked_at", { withTimezone: true }).notNull().defaultNow(),
  pauseConfirmedAt: timestamp("pause_confirmed_at", { withTimezone: true }),
  verification: text("verification").notNull().default("pending"), // 'pending' | 'verified' | 'unverified'
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  unverifiedAt: timestamp("unverified_at", { withTimezone: true }),
  unverifiedReason: text("unverified_reason"), // 'not_confirmed' | 'resume_unresolved' | 'read_disagrees'
  resumeUserId: text("resume_user_id"),
  resumeAgentSessionId: text("resume_agent_session_id"),
  resumeRequestedAt: timestamp("resume_requested_at", { withTimezone: true }),
  resumeCommandId: text("resume_command_id"),
  resumeConfirmedAt: timestamp("resume_confirmed_at", { withTimezone: true }),
  withdrawn: boolean("withdrawn").notNull().default(false),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closeReason: text("close_reason"), // 'resumed' | 'call-ended'
  limitSeconds: integer("limit_seconds").notNull(),
  limitPrompts: integer("limit_prompts").notNull().default(0),
  limitPromptedAt: timestamp("limit_prompted_at", { withTimezone: true }),
  leadAlertedAt: timestamp("lead_alerted_at", { withTimezone: true }),
  lastReadAt: timestamp("last_read_at", { withTimezone: true }),
  fileFromMs: integer("file_from_ms"),
  fileToMs: integer("file_to_ms"),
  foundInFile: text("found_in_file"), // 'found' | 'estimated' | 'not-found'
  /** The first read that ever showed it paused: never cleared; the import measures from it. */
  firstConfirmedAt: timestamp("first_confirmed_at", { withTimezone: true }),
  /** Never cleared: the segment is held for review. */
  undoneAt: timestamp("undone_at", { withTimezone: true }),
  undoneCount: integer("undone_count").notNull().default(0),
  autoRepauses: integer("auto_repauses").notNull().default(0),
  /** What is cut from AI for it (file ms), and the length of a gap the provider cut out. */
  cutFromMs: integer("cut_from_ms"),
  cutToMs: integer("cut_to_ms"),
  gapLengthMs: integer("gap_length_ms"),
}, (t) => [index("recording_pauses_interaction_idx").on(t.interactionId, t.pauseRequestedAt)]);
