import { pgEnum } from "drizzle-orm/pg-core";

// The suite's role vocabulary (migration 0059 renamed the 'owner' label to
// 'admin'). Deliberately NOT re-derived from @codefox/shared's `ROLES` array:
// drizzle needs a literal tuple to infer the column type, and a schema file
// that reads its values from another package makes the migration history
// harder to follow, not easier. This tuple must match `ROLES`, and match what
// the Codefox Admin console offers for `fennec` in `APP_ROLE_VOCABULARY`, which
// is the half that drifted the day 0059 landed.
export const userRole = pgEnum("user_role", ["admin", "member"]);

// What kind of principal a user row is. A `person` signs in; an `agent` (the
// company's always-on agent, provisioned by Codefox Admin) never does, reaches
// Fennec only through the MCP server, and is left out of the places where a
// human is assumed: round-robin, owner pickers, SSO (migration 0088).
export const userKind = pgEnum("user_kind", ["person", "agent"]);

// An email template's language. A contact's is the `language` option list since migration 0205 (PLAT-15).
export const language = pgEnum("language", ["ar", "fr", "en"]);

export const contactSource = pgEnum("contact_source", [
  "website",
  "outbound",
  "referral",
  "import",
  "manual",
]);

export const activityKind = pgEnum("activity_kind", [
  "note",
  "email_sent",
  "email_event",
  "meeting",
  "call",
  "stage_changed",
  "task_done",
  "system",
]);

export const subjectType = pgEnum("subject_type", ["contact", "deal", "company"]);

export const dealStatus = pgEnum("deal_status", ["open", "won", "lost"]);

// A lead's status was the lead_status enum until migration 0146: it is
// text now, held to the lead stage list (option_list_items, list lead_stage) by
// a foreign key, so an admin can add a stage. See modules/leads/stage-roles.ts.

// A partnership lead's status and a partner's kind were the partner_lead_status
// and partner_kind enums until migration 0175: text now, held to the
// option lists of those names (option_list_items) by a foreign key, so an admin
// adds one. See modules/settings/option-roles.ts for what each role does.

// A converted Partner's lifecycle: pending (agreement not yet signed) → active → ended.
export const partnerStatus = pgEnum("partner_status", ["pending", "active", "ended"]);

export const callDirection = pgEnum("call_direction", ["inbound", "outbound"]);

// Sales-target window (brief §21): monthly, quarterly, or annual.
// Day and week since migration 0165: a measure target can be set per day or week.
export const targetPeriod = pgEnum("target_period", ["day", "week", "month", "quarter", "year"]);

// A call's outcome was the call_outcome enum until migration 0175: text now,
// held to the call_outcome option list, each outcome with its role.

export const emailStatus = pgEnum("email_status", [
  "queued",
  "sent",
  "delivered",
  "opened",
  "clicked",
  "bounced",
  "failed",
]);

export const enrollmentStatus = pgEnum("enrollment_status", [
  "active",
  "completed",
  "stopped",
]);

export const jobStatus = pgEnum("job_status", [
  "pending",
  "running",
  "done",
  "failed",
  "dead",
]);

export const deliveryStatus = pgEnum("delivery_status", [
  "pending",
  "processed",
  "skipped",
  "failed",
]);

export const ruleTrigger = pgEnum("rule_trigger", [
  "deal_created",
  "deal_stage_changed",
  "deal_idle",
  "deal_warmth_dropped",
  "task_overdue",
  "email_opened",
  "email_clicked",
  "email_bounced",
  "contact_created",
  // Play 18: the deal's SOW came back signed (migration 0082).
  "sow_signed",
  // A lead a channel created, for routing it (PROC-10, migration 0190).
  "lead_created",
]);

export const analyticsEventType = pgEnum("analytics_event_type", [
  "lead_captured",
  "contact_created",
  "deal_created",
  "deal_stage_changed",
  "deal_won",
  "deal_lost",
  "email_sent",
  "email_opened",
  "email_clicked",
  "email_bounced",
  "task_completed",
  "sla_met",
  "sla_breached",
  "sequence_enrolled",
  "sequence_completed",
  "sequence_stopped",
]);

export const acquisitionSourceType = pgEnum("acquisition_source_type", ["linkedin_jobs"]);

export const acquisitionRunStatus = pgEnum("acquisition_run_status", [
  "running",
  "succeeded",
  "partial",
  "throttled",
  "failed",
  "abandoned",
]);

export const acquisitionIdentityConfidence = pgEnum("acquisition_identity_confidence", [
  "provisional",
  "corroborated",
  "strong",
  "ambiguous",
]);

export const acquisitionProspectStatus = pgEnum("acquisition_prospect_status", [
  "queued",
  "action_ready",
  "needs_review",
  "rejected",
  "accepted",
  "dismissed",
  "converted",
  "archived",
]);
