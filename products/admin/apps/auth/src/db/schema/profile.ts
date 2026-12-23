import { customType, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { identities } from "./identity";

/**
 * `key` is random and changes with every new photo, so the address cannot be guessed from an id and dies when
 * the photo is replaced or removed.
 */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

export const PHOTO_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const PHOTO_SOURCES = ["upload", "google", "microsoft"] as const;

export const identityPhotos = pgTable("identity_photos", {
  identityId: text("identity_id")
    .primaryKey()
    .references(() => identities.id, { onDelete: "cascade" }),
  key: text("key").notNull().unique(),
  bytes: bytea("bytes").notNull(),
  contentType: text("content_type").notNull().$type<(typeof PHOTO_TYPES)[number]>(),
  sha256: text("sha256").notNull(),
  source: text("source").notNull().$type<(typeof PHOTO_SOURCES)[number]>(),
  /** So a sign-in can tell a new picture from the kept one. */
  sourceUrl: text("source_url"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
