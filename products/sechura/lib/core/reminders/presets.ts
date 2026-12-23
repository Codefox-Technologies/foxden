import { zonedInstant, zonedParts } from "@codefox/shared/calendar/business-time.ts";

/** The browser's time zone. API callers send absolute timestamps. */
export const REMINDER_PRESETS = ["in_1_hour", "tomorrow_morning", "next_monday"] as const;
export type ReminderPreset = (typeof REMINDER_PRESETS)[number];
export const PRESET_LABEL: Record<ReminderPreset, string> = {
  in_1_hour: "In 1 hour", tomorrow_morning: "Tomorrow, 09:00", next_monday: "Next Monday, 09:00",
};
const MORNING = 9;

export function presetTime(preset: ReminderPreset, now: Date, zone: string): Date {
  if (preset === "in_1_hour") return new Date(Math.ceil((now.getTime() + 3_600_000) / 60_000) * 60_000);
  const p = zonedParts(now, zone);
  // Monday is weekday 1: strictly after today, so a Monday asks for the one a week on.
  const ahead = preset === "tomorrow_morning" ? 1 : ((8 - p.weekday) % 7) || 7;
  return zonedInstant(p.year, p.month, p.day + ahead, MORNING, zone);
}

/** UTC where the browser can't say. */
export function browserZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}
