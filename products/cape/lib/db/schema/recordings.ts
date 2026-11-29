import { boolean, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { interactions } from "./engine";

/**
 * A declared recording profile (`05` v3 RP-1): a typed capability, per driver
 * **and per topology**, not a method name.
 *
 * `evidenceRef` is the load-bearing column. A profile without one is `unknown`,
 * `unknown` behaves as `no`, and **nothing is recorded in production under an
 * undeclared profile**. That is the same refusing default as every other
 * capability in the contract, applied where getting it wrong means capturing a
 * person's voice under a claim we never tested.
 *
 * `topologies` is RP-3 stated as data: profile A (conference two-channel) mixes
 * the customer with every later participant on channel 2 in an **agent-first**
 * conference, and no channel map can unmix that audio afterwards. So a profile
 * enumerates exactly the topologies it covers and refuses the rest — outbound
 * pre-join, progressive and power are never profile A.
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
  /** 0050 (SV-3): whether a lead's whisper can be in the recording; `unknown` behaves as `no`. */
  capturesWhisper: text("captures_whisper").$type<"yes" | "no" | "unknown">().notNull().default("unknown"),
  pausable: text("pausable").notNull(),
  stoppable: text("stoppable").notNull(),
  /** How capture is actually made to stop — and whether that is provable at all. */
  captureStopMechanism: text("capture_stop_mechanism").notNull(), // 'stop' | 'permanent-pause' | 'terminate-resource'
  startBoundary: text("start_boundary").notNull(), // 'answer' | 'join' | 'first-audio'
  processingRegion: text("processing_region"),
  encryptionCompatible: text("encryption_compatible").notNull().default("unknown"),
  externalStorageCompatible: text("external_storage_compatible").notNull().default("unknown"),
  /** The experiment that settled this profile (XP-9 / gate G4). Null ⇒ unknown ⇒ no. */
  evidenceRef: text("evidence_ref"),
  declaredAt: timestamp("declared_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A recording (`rec_`) and its plan, which `05` v3 §5 requires to exist
 * **before any audio**: policy version, notice requirement and evidence,
 * capture-start rule, channel map, capture paths, renditions, retention class.
 *
 * `state` carries the one value that is easy to leave out and expensive to
 * lack: `capture-refused-unverified`. Per FX-13 and ruling 21, when a recording
 * refusal cannot be proved complete, the engine does not proceed as though it
 * were — it isolates (confirmed cessation, or termination of the recorded
 * resource) or fails closed, and the refusal-dependent activity does not
 * continue. Quarantining the bytes that reached us is **not** isolation
 * (`9C` A2); it runs alongside whichever branch actually isolated.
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
    /** D17: `notice-first` is the recommended default, and its true scope is that it prevents OUR capture, not the provider's processing of live audio. */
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
 * A recording segment (`rsg_`): one provider file, with the manifest RP-8
 * requires — channel map, participant timeline (including each member's
 * admission state), pause spans, capture-stop boundary and its verification
 * state.
 *
 * RP-9 is why hold and treatment spans are explicit: under profile A hold music
 * is not captured, and without the manifest the resulting silence would be
 * indistinguishable from a fault. That is also why the import's energy check is
 * asymmetric (RC-5) — identical channels on a two-channel profile *is* a fault,
 * a silent channel is only `attribution_suspect` where the manifest says both
 * roles were present, unheld and unpaused, and a suspect segment goes to a
 * worklist and never has its audio deleted.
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
    /** The `seg_` this span belongs to, so `02`'s agent segments and the audio line up. */
    agentSegmentId: text("agent_segment_id"),
    captureStartedAt: timestamp("capture_started_at", { withTimezone: true }),
    captureStopBoundary: text("capture_stop_boundary"),
    captureStopVerified: text("capture_stop_verified").notNull().default("unknown"), // 'yes' | 'no' | 'unknown'
    importState: text("import_state").notNull().default("pending"), // 'pending' | 'imported' | 'attribution_suspect' | 'quarantined' | 'failed'
    storageKey: text("storage_key"),
    sha256: text("sha256"),
    durationMs: integer("duration_ms"),
    /** 0014: the audio was deleted (the row, hash and manifest stay). */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedReason: text("deleted_reason"), // 'retention'
    /** 0020: the provider's copy was deleted after our verified import (CAPE_PROVIDER_RECORDING_DELETE; on unless `off` since the founder's ruling). */
    providerDeletedAt: timestamp("provider_deleted_at", { withTimezone: true }),
    /** 0021: deletion attempts (kept or failed included), recorded before each request; the pass backs off on them. */
    providerDeleteAttempts: integer("provider_delete_attempts").notNull().default(0),
    providerDeleteAttemptedAt: timestamp("provider_delete_attempted_at", { withTimezone: true }),
    /** 0022 (decision D23): an outage voicemail the provider's records prove was routed to this instance — its provider copy may go too. Null: not an outage import, or one from before 0022. */
    outageRoutedHere: boolean("outage_routed_here"),
    /** 0051 (review 5d I5): an admin released a quarantined segment back to normal access — who, when, why. Never to AI. */
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedBy: text("released_by"),
    releaseReason: text("release_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("recording_segments_recording_idx").on(t.recordingId)],
);

/**
 * A pause of a call's recording for sensitive details (`rps_`, 0047; plan 04 Phase 3, stage 5d) — SQL 0047 is
 * normative. `verification` is what the provider's read-back proved: only `verified` is ever shown as "Recording
 * paused". Closed only by a person's Resume (`resumed`, read back) or the call ending (`call-ended`), never a timer.
 * `fileFromMs`/`fileToMs`/`foundInFile` are where the import found the gap in the stored file.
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
  /** When the current pause command was asked for — its 5 s run from here (Pause again restarts them). */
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
  /** 0051 (review C1): the first read that ever showed it paused — never cleared; the import measures from it. */
  firstConfirmedAt: timestamp("first_confirmed_at", { withTimezone: true }),
  /** 0051 (review C1): a Resume took effect inside the pause, or the provider recorded again — never cleared; held for review. */
  undoneAt: timestamp("undone_at", { withTimezone: true }),
  undoneCount: integer("undone_count").notNull().default(0),
  /** 0051 (orchestrator ruling): the engine's automatic re-pauses after an undo, at most `AUTO_REPAUSE_CAP`. */
  autoRepauses: integer("auto_repauses").notNull().default(0),
  /** 0051 (review I3): what is cut from AI for it (file ms), and the length of a gap the provider cut out (M9). */
  cutFromMs: integer("cut_from_ms"),
  cutToMs: integer("cut_to_ms"),
  gapLengthMs: integer("gap_length_ms"),
}, (t) => [index("recording_pauses_interaction_idx").on(t.interactionId, t.pauseRequestedAt)]);
