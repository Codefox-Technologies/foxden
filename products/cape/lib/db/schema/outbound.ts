import { bigint, boolean, index, integer, jsonb, pgTable, smallint, text, timestamp } from "drizzle-orm/pg-core";

/** Plan 03 P1: one evaluation of the lawful-call admission, append-only — SQL 0029 is normative. */
export const callAdmissions = pgTable("call_admissions", {
  id: text("id").primaryKey(), // pol_
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  interactionId: text("interaction_id"),
  attemptId: text("attempt_id"),
  phase: text("phase").notNull(), // 'decision' | 'fence'
  purpose: text("purpose").notNull(),
  toE164: text("to_e164"),
  fromNumberId: text("from_number_id"),
  verdict: text("verdict").notNull(), // 'admitted' | 'refused'
  reasons: jsonb("reasons").$type<string[]>().notNull().default([]),
  profileVersion: text("profile_version").notNull(),
  suppressionVersion: bigint("suppression_version", { mode: "number" }).notNull().default(0),
  windowVerdict: jsonb("window_verdict").$type<Record<string, unknown> | null>(),
  evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
  evaluatedAt: timestamp("evaluated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("call_admissions_interaction_idx").on(t.interactionId, t.evaluatedAt)]);

/** Plan 03 P1: one customer-directed origination (`att_`) — SQL 0029 is normative. */
export const outboundAttempts = pgTable("outbound_attempts", {
  id: text("id").primaryKey(), // att_
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  interactionId: text("interaction_id").notNull(),
  agentSessionId: text("agent_session_id").notNull(),
  toE164: text("to_e164").notNull(),
  fromNumberId: text("from_number_id").notNull(),
  purpose: text("purpose").notNull(), // 'reply' | 'service' | 'sales' | 'consent-request'
  source: text("source").notNull(), // 'dialpad' | 'worklist' | 'callback' | 'list'
  sourceRef: text("source_ref"),
  admissionId: text("admission_id").notNull(),
  legId: text("leg_id"),
  placement: text("placement").notNull().default("pending"), // 'pending' | 'placed' | 'unknown' | 'never-executed'
  result: text("result"), // `lib/outbound/status.ts` — 'answered' | 'busy' | … | 'not-placed'
  resultDetail: text("result_detail"),
  providerStatus: text("provider_status"),
  sipCause: text("sip_cause"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  dialCommittedAt: timestamp("dial_committed_at", { withTimezone: true }),
  dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
  ringStartedAt: timestamp("ring_started_at", { withTimezone: true }),
  answeredAt: timestamp("answered_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  /** 0053 (plan 03 P7): the campaign it was dialled for, its ring time, the outcome set's version its wrap-up takes, and the
   * agent's disposition (the latest wrap-up's outcome). */
  campaignId: text("campaign_id"),
  ringSeconds: smallint("ring_seconds").notNull().default(25),
  outcomeSetId: text("outcome_set_id").notNull().default("ocs_builtinOutbound1"),
  outcomeSetVersion: integer("outcome_set_version").notNull().default(1),
  disposition: text("disposition"),
  /** 0081: the time limit it was dialled with (the tenant's longest call then); NULL before 0081 — the old fixed 2 h. */
  maxSeconds: integer("max_seconds"),
}, t => [index("outbound_attempts_client_idx").on(t.clientId, t.createdAt), index("outbound_attempts_session_idx").on(t.agentSessionId, t.createdAt)]);

/** The do-not-call list admission rule 5 reads (plan 03 P2's columns) — SQL 0029 is normative. Never deleted. */
export const suppressionEntries = pgTable("suppression_entries", {
  id: text("id").primaryKey(), // sup_
  version: bigint("version", { mode: "number" }).notNull(),
  tenantId: text("tenant_id").notNull(),
  scope: text("scope").notNull(), // 'tenant' | 'client' | 'campaign'
  scopeId: text("scope_id").notNull(),
  e164: text("e164").notNull(),
  source: text("source").notNull(), // 'objection' | 'fennec' | 'tenant-block' | 'registry' | 'import'
  reason: text("reason"),
  addedBy: text("added_by"),
  interactionId: text("interaction_id"),
  effectiveAt: timestamp("effective_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  removedBy: text("removed_by"),
}, t => [index("suppression_entries_number_idx").on(t.tenantId, t.e164)]);

/** Plan 03 P3: Settings → Calling, one row per tenant (absent = `lib/admin/calling.ts`'s defaults) — SQL 0034 is normative. */
export const outboundSettings = pgTable("outbound_settings", {
  tenantId: text("tenant_id").primaryKey(),
  countries: jsonb("countries").$type<string[]>().notNull(),
  defaultNumberId: text("default_number_id"),
  purposes: jsonb("purposes").$type<{ agent: string[]; lead: string[] }>().notNull(),
  /** 0081: the longest an outbound call may last, in minutes (5–240), and whether special-rate numbers may be called. */
  maxCallMinutes: integer("max_call_minutes").notNull().default(60),
  specialRateNumbers: boolean("special_rate_numbers").notNull().default(false),
  /** 0092: the outcome set a call outside a campaign takes; null = the built-in outbound set. */
  outcomeSetId: text("outcome_set_id"),
  /** 0100: the country a national number is read in, and the one sales calls may go to (ISO 3166 alpha-2). */
  homeCountry: text("home_country").notNull().default("ZA"),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Plan 03 P3, D9: the logged admin setting's history, append-only; the latest row is the setting — SQL 0034. */
export const admissionOverrides = pgTable("admission_overrides", {
  id: text("id").primaryKey(), // aov_
  tenantId: text("tenant_id").notNull(),
  kind: text("kind").notNull(), // 'own-b2b-sales'
  state: text("state").notNull(), // 'on' | 'off'
  reason: text("reason").notNull(),
  setBy: text("set_by").notNull(),
  setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  /** 0035 (review I2): the one client an "on" covers — Codefox's own. */
  clientId: text("client_id"),
});

/** Plan 03 P3: the consent / existing-customer evidence ledger, append-only — SQL 0034. */
export const consentRecords = pgTable("consent_records", {
  id: text("id").primaryKey(), // cns_
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  e164: text("e164").notNull(),
  kind: text("kind").notNull(), // 'consent' | 'existing-customer'
  outcome: text("outcome").notNull(), // 'given' | 'refused'
  source: text("source").notNull(), // 'on-call' | 'admin' | 'import' (0048: an existing customer from a list's reference column)
  interactionId: text("interaction_id"),
  recordingId: text("recording_id"),
  offsetMs: integer("offset_ms"),
  scriptVersion: text("script_version"),
  reference: text("reference"),
  recordedBy: text("recorded_by").notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  /** 0048: the list whose reference column recorded it (`source = 'import'`). */
  listId: text("list_id"),
});

/** Plan 03 P3: the registry's "not blocked" answers — empty until a registry exists (deny-by-default) — SQL 0034. */
export const registryClearances = pgTable("registry_clearances", {
  id: text("id").primaryKey(), // rgc_
  tenantId: text("tenant_id").notNull(),
  e164: text("e164").notNull(),
  clearedUntil: timestamp("cleared_until", { withTimezone: true }).notNull(),
  source: text("source").notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Plan 03 P5: a callback for one agent or the team — SQL 0038 is normative (its life is told there). */
export const callbacks = pgTable("callbacks", {
  id: text("id").primaryKey(), // cbk_
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  interactionId: text("interaction_id").notNull(),
  e164: text("e164").notNull(),
  numberId: text("number_id"),
  purpose: text("purpose").notNull(), // 'reply' | 'service' | 'sales'
  ownerKind: text("owner_kind").notNull(), // 'user' | 'team'
  ownerUserId: text("owner_user_id"),
  dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
  zone: text("zone").notNull(),
  zoneSource: text("zone_source").notNull(), // 'number' | 'line'
  requested: boolean("requested").notNull().default(false),
  note: text("note"),
  state: text("state").notNull().default("pending"), // 'pending' | 'due' | 'dialled' | 'closed'
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  dueMarkedAt: timestamp("due_marked_at", { withTimezone: true }),
  takenBy: text("taken_by"),
  takenAt: timestamp("taken_at", { withTimezone: true }),
  dialledInteractionId: text("dialled_interaction_id"),
  attempts: smallint("attempts").notNull().default(0),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closedBy: text("closed_by"),
  closeReason: text("close_reason"), // 'done' | 'called' | 'replaced'
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("callbacks_open_idx").on(t.tenantId, t.ownerKind, t.ownerUserId, t.dueAt)]);
