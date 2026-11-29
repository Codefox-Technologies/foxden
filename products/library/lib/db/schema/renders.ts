import { boolean, customType, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * PDF export (design §10, 0020_renders): what each PDF was made from, and the
 * organisation's brand, which its PDFs wear.
 */

export type RenderStatus = "queued" | "done" | "failed";

/** Why a render was not made: the page's own fault (the first four), or Library's. */
export type RenderError = "deadline" | "out-of-memory" | "crashed" | "too-many-pages" | "too-large" | "unreachable" | "refused" | "gone" | "over-quota";

/** What the PDF was printed with. */
export interface RenderOptions {
  paper: "A4" | "Letter";
  timeoutMs: number;
  maxPages: number;
}

/** Which renderer made it, as the renderer said. */
export interface RendererProvenance {
  build: string;
  chromium: string;
  image: string | null;
}

/** One PDF asked for, from queued to done (its version) or failed (why). The source's ids go when the source is removed; its title and number stay. */
export const renders = pgTable("renders", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  sourcePageId: text("source_page_id"),
  sourceVersionId: text("source_version_id"),
  sourceVersion: integer("source_version").notNull(),
  sourceTitle: text("source_title").notNull(),
  sourceKind: text("source_kind").notNull().$type<"doc" | "artifact">(),
  /** The source held a credential when it was rendered: the PDF stays flagged whatever its own scan finds. */
  sourceFlagged: boolean("source_flagged").notNull().default(false),
  outputPageId: text("output_page_id"),
  outputVersionId: text("output_version_id").unique(),
  status: text("status").notNull().$type<RenderStatus>().default("queued"),
  error: text("error").$type<RenderError>(),
  message: text("message"),
  options: jsonb("options").$type<RenderOptions>().notNull(),
  renderer: jsonb("renderer").$type<RendererProvenance>(),
  pages: integer("pages"),
  requestedBy: text("requested_by").notNull(),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export type Paper = "A4" | "Letter";
export type LogoType = "image/png" | "image/jpeg" | "image/webp";

/** An organisation's own brand: never Codefox's. Unset, its PDFs wear Library's own look. */
export const brands = pgTable("brands", {
  organisationId: text("organisation_id").primaryKey(),
  name: text("name"),
  /** `#rrggbb`, lowercase. */
  accent: text("accent"),
  paper: text("paper").notNull().$type<Paper>().default("A4"),
  logo: bytea("logo"),
  logoType: text("logo_type").$type<LogoType>(),
  logoSha256: text("logo_sha256"),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
