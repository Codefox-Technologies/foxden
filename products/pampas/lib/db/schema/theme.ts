import { integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { Theme } from "@codefoxai/pampas-core";
import { users } from "./auth";

export const themePresets = pgTable("theme_presets", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  theme: jsonb("theme").$type<Partial<Theme>>().notNull(),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("theme_presets_name_uq").on(t.name)]);

export const instanceFonts = pgTable("instance_fonts", {
  id: text("id").primaryKey(),
  family: text("family").notNull(),
  weights: integer("weights").array().notNull(),
  files: jsonb("files").$type<Array<{ weight: number; file: string }>>().notNull(),
  license: text("license").notNull().default("OFL"),
  downloadedBy: text("downloaded_by").references(() => users.id, { onDelete: "set null" }),
  downloadedAt: timestamp("downloaded_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("instance_fonts_family_uq").on(t.family)]);

export type InstanceFont = typeof instanceFonts.$inferSelect;
