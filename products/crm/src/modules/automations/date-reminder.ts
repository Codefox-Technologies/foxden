export interface DateReminder {
  id: string;
  name: string;
  brandId: string | null;
  dateField: string;
  daysAway: number;
  how: "task" | "notice";
  text: string;
}

type Raw = { id: string; name: string; brandId: string | null; trigger: string; conditions: Record<string, unknown>; actions: Array<Record<string, unknown>> };

/** Null when the rule does more than remind the owner (the JSON editor keeps it). */
export function dateReminderOf(rule: Raw): DateReminder | null {
  const [action, ...more] = rule.actions;
  const { dateField, daysAway, ...other } = rule.conditions as { dateField?: string; daysAway?: number };
  if (rule.trigger !== "deal_date_near" || more.length || !action || !dateField || daysAway === undefined || Object.keys(other).length) return null;
  const base = { id: rule.id, name: rule.name, brandId: rule.brandId, dateField, daysAway };
  if (action.type === "create_task" && action.toOwner === true && action.dueInBusinessDays === undefined) return { ...base, how: "task", text: String(action.title) };
  if (action.type === "notify" && action.audience === "owner") return { ...base, how: "notice", text: String(action.message) };
  return null;
}
