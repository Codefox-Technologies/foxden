import { pgEnum } from "drizzle-orm/pg-core";

// A literal tuple because drizzle needs one to infer the column type. It must match @codefox/shared's
// `ROLES`, and what Codefox Admin offers for `fennec` in `APP_ROLE_VOCABULARY`.
export const userRole = pgEnum("user_role", ["admin", "member"]);

// A `person` signs in; an `agent` never does, reaches Fennec only through MCP, and is left out where a
// human is assumed: round-robin, owner pickers, SSO (migration 0088).
export const userKind = pgEnum("user_kind", ["person", "agent"]);

// An email template's language. A contact's is the `language` option list.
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

// A lead's status is text, held to the lead stage list (option_list_items, list lead_stage) by a foreign
// key (migration 0146), so an admin can add a stage. See modules/leads/stage-roles.ts.

// A partnership lead's status and a partner's kind are text, held to the option lists of those names by a
// foreign key (migration 0175). See modules/settings/option-roles.ts for what each role does.

// pending (agreement not yet signed), then active, then ended.
export const partnerStatus = pgEnum("partner_status", ["pending", "active", "ended"]);

export const callDirection = pgEnum("call_direction", ["inbound", "outbound"]);

// Day and week (migration 0165) are for measure targets.
export const targetPeriod = pgEnum("target_period", ["day", "week", "month", "quarter", "year"]);

// A call's outcome is text, held to the call_outcome option list (migration 0175), each outcome with its
// role.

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
  // The deal's SOW came back signed (migration 0082).
  "sow_signed",
  // A lead a channel created, for routing it (migration 0190).
  "lead_created",
  // A date on a deal is the rule's number of days away (migration 0239, deals/date-rules.ts).
  "deal_date_near",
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
