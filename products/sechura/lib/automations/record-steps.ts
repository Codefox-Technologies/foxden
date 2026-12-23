import type { ActionT } from "./contract";

/**
 * Steps that need the run's record. A schedule and an email never have one, so publishing refuses these
 * there and the builder doesn't offer them: they used to publish and fail every run. `ai_step`, a for_each
 * over links or rows, and a wait for a record change need the record too, and are checked beside these.
 * No imports: the builder's client bundle reads this.
 */
export const RECORD_STEPS: ReadonlySet<string> = new Set([
  "set_field", "clear_field", "move_stage", "move_board", "create_linked_record", "duplicate", "archive", "assign",
  "create_checklist", "notify", "send_email", "create_from_rows", "start_sla", "pause_sla", "resume_sla", "stop_sla",
  "render_document", "create_signature_document", "send_form", "request_approval",
]);

export const needsRecord = (a: ActionT): boolean =>
  RECORD_STEPS.has(a.kind) || (a.kind === "for_each" && !("trigger" in a.over)) || (a.kind === "wait_for" && a.event.startsWith("record."));

/** Nothing can find a record for these (an email never picks one). */
export const RECORDLESS_TRIGGERS: ReadonlySet<string> = new Set(["schedule", "email.received"]);
