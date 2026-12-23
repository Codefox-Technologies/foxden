/** Index = JavaScript's getUTCDay (0 Sunday), as the business calendar stores its week. */
export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type WeekStart = (typeof WEEKDAYS)[number];
export const DEFAULT_WEEK_START: WeekStart = "mon";
export const WEEKDAY_NAMES: Record<WeekStart, string> = {
  sun: "Sunday", mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday",
};
export const isWeekStart = (v: unknown): v is WeekStart => typeof v === "string" && (WEEKDAYS as readonly string[]).includes(v);

/** 0 Sunday … 6 Saturday. */
export const weekStartDay = (w: WeekStart): number => WEEKDAYS.indexOf(w);

export const weekOrder = (weekStart: WeekStart = DEFAULT_WEEK_START): number[] =>
  Array.from({ length: 7 }, (_, i) => (weekStartDay(weekStart) + i) % 7);
