import { date, jsonb, pgTable, primaryKey, text, timestamp, unique } from "drizzle-orm/pg-core";
import { tenants } from "./scope";

/** The business-hours calendar (`02` v4 §4.8). SQL (0007) is normative. */
export interface WeeklyInterval { day: number; open: string; close: string }
export interface DayInterval { open: string; close: string }

export const calendars = pgTable("calendars", {
  id: text("id").primaryKey(), // cal_
  tenantId: text("tenant_id").notNull().unique().references(() => tenants.id, { onDelete: "restrict" }),
  name: text("name").notNull(),
  timeZone: text("time_zone").notNull(),
  weekly: jsonb("weekly").$type<WeeklyInterval[]>().notNull(),
  holidaySet: text("holiday_set"),
  holidayRule: text("holiday_rule").notNull().default("none"), // 'none' | 'sunday-to-monday'
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const calendarDays = pgTable("calendar_days", {
  id: text("id").primaryKey(),
  calendarId: text("calendar_id").notNull().references(() => calendars.id, { onDelete: "cascade" }),
  date: date("date").notNull(), // 'YYYY-MM-DD' in the calendar's zone
  kind: text("kind").notNull(), // 'closed' | 'open' | 'hours'
  intervals: jsonb("intervals").$type<DayInterval[]>(),
  reason: text("reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [unique("calendar_days_one_per_date").on(t.calendarId, t.date)]);

export const publicHolidays = pgTable("public_holidays", {
  holidaySet: text("holiday_set").notNull(),
  date: date("date").notNull(),
  name: text("name").notNull(),
}, t => [primaryKey({ columns: [t.holidaySet, t.date] })]);
