import type { ActivityLine, AreaWords } from "@/lib/audit/words";
import { KIND_WORDS } from "@/lib/plans/words";

/** Its `kind`, never its name: the log keeps ids and words. */
const thing = (l: ActivityLine): string => (typeof l.meta.kind === "string" && Object.hasOwn(KIND_WORDS, l.meta.kind) ? KIND_WORDS[l.meta.kind as keyof typeof KIND_WORDS].one : "a thing");

export const plansWords: AreaWords = {
  "plan.threshold_added": () => "Added a campaign alert",
  "plan.threshold_removed": () => "Removed a campaign alert",
  "plan.created": () => "Made a campaign",
  "plan.updated": () => "Changed a campaign",
  "plan.archived": () => "Archived a campaign",
  "plan_number.created": () => "Created a daily number",
  "plan_number.updated": () => "Changed a daily number",
  "plan_number.archived": () => "Archived a daily number",
  "plan_number.rotated": () => "Set a secret for a daily number",
  "plan_number.recorded": () => "Recorded a daily value",
  "plan_task_kind.created": () => "Added a task kind",
  "plan_task_kind.renamed": () => "Renamed a task kind",
  "plan_task_kind.archived": () => "Archived a task kind",
  "plan_place.created": () => "Added a place",
  "plan_place.updated": () => "Changed a place",
  "plan_place.archived": () => "Archived a place",
  "plan_template.created": () => "Saved a campaign template",
  "plan_template.archived": () => "Retired a campaign template",
  "plan_task.repeated": () => "Repeated a task through the end of the campaign",
  "plan_task.created": () => "Added a task to a campaign",
  "plan_task.updated": () => "Changed a task",
  "plan_task.done": () => "Marked a task done",
  "plan_task.skipped": () => "Skipped a task",
  "plan_task.linked": () => "Made a tagged short link for a task",
  "plan.item_added": (l) => `Added ${thing(l)} to a campaign${l.meta.moved === true ? ", from an archived campaign" : ""}`,
  "plan.item_removed": (l) => `Took ${thing(l)} out of a campaign`,
};
