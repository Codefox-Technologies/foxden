import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export { jobOutbox } from "@codefox/shared/db/chassis-schema.ts";

export const instanceSettings = pgTable("instance_settings", {
  id: text("id").primaryKey().default("default"),
  orgName: text("org_name"),
  operatorContact: text("operator_contact"),
  /** Null = Cape's defaults. */
  telnyxProfile: jsonb("telnyx_profile"),
  twilioFallbackUrl: text("twilio_fallback_url"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
