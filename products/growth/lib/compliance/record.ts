import { csvLine } from "@codefox/shared/files/csv.ts";
import { inArray, type SQL } from "drizzle-orm";
import { systemActor, type ActivityEntry } from "@/lib/audit/read";
import { activitySentence } from "@/lib/audit/words";
import { auditEvents } from "@/lib/db/schema";
import { PERSON_ACTIONS } from "./people/find";

/**
 * The Activity log's Privacy filter: people's requests handled, and every change to a rule on asking, keeping,
 * consent and who may be reached.
 */
export const PRIVACY_ACTIONS: readonly string[] = [
  ...PERSON_ACTIONS,
  "tracking.rules_changed",
  "tracking.rules_released",
  "tracked_site.changed",
  "tracking.changed",
  "listening.settings_changed",
  "paid.rules_changed",
  "paid.audience_changed",
  "form.updated",
  "forms.confirm_default_set",
  "company.address_rule_set",
  "journey.topics_rule_changed",
  "outreach.rule_switched_on",
  "outreach.rule_changed",
  "outreach.rule_turned_off",
  "studio.settings_changed",
  "watch.names_company",
  "compliance.preset_applied",
  "compliance.preset_undone",
  "compliance.following_stopped",
  "compliance.following_stop_asked",
  "compliance.change_asked",
  "compliance.change_released",
  "compliance.change_sent_back",
  "compliance.words_copied",
];

export const privacyWhere = (): SQL => inArray(auditEvents.action, [...PRIVACY_ACTIONS]);

export const whoOf = (e: ActivityEntry): string => ("system" in e.actor ? systemActor(e.action) : e.actor.name);
export const activityActor = (e: ActivityEntry): { name: string; kind: "person" | "agent" | "machine" } => ({
  name: whoOf(e),
  kind: "system" in e.actor ? "machine" : e.actor.agent ? "agent" : "person",
});
export const throughOf = (e: ActivityEntry): string => ("system" in e.actor ? "the app" : e.actor.agent ? "an assistant" : "a person");

export const RECORD_CSV_HEAD = "at,who,through,action,what_happened,target\n";
export const recordCsvLine = (e: ActivityEntry): string => `${csvLine([e.at.toISOString(), whoOf(e), throughOf(e), e.action, activitySentence(e), e.target ?? ""])}\n`;
