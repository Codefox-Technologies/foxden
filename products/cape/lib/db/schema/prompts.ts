import { index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { numbers, tenants } from "./scope";

/**
 * 0078: caller prompts as a per-tenant library (`lib/prompts/*`). A prompt's words are always kept — they are what
 * the carrier says when there is no audio to play — and its source says what a caller hears: the carrier's TTS of the
 * words, the words in an AI voice, or an operator's recording. Numbers point at prompts per slot (`number_prompts`),
 * so one prompt serves several numbers, and a later call-flow builder can point at the same ids.
 */
export const PROMPT_SOURCES = ["carrier", "ai", "upload"] as const;
export type PromptSource = typeof PROMPT_SOURCES[number];

/** One stored audio file: content-addressed under STORAGE_DIR, never rewritten. AI audio carries its cache key. */
export const promptAudio = pgTable(
  "prompt_audio",
  {
    id: text("id").primaryKey(), // pau_
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "restrict" }),
    kind: text("kind").$type<"ai" | "upload">().notNull(),
    cacheKey: text("cache_key"),
    model: text("model"),
    voice: text("voice"),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    contentType: text("content_type").$type<"audio/wav" | "audio/mpeg">().notNull(),
    bytes: integer("bytes").notNull(),
    durationMs: integer("duration_ms").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("prompt_audio_cache_idx").on(t.tenantId, t.cacheKey).where(sql`cache_key IS NOT NULL`)],
);

export const prompts = pgTable(
  "prompts",
  {
    id: text("id").primaryKey(), // prm_
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    text: text("text").notNull(),
    source: text("source").$type<PromptSource>().notNull().default("carrier"),
    voice: text("voice"),
    aiAudioId: text("ai_audio_id").references(() => promptAudio.id, { onDelete: "restrict" }),
    uploadAudioId: text("upload_audio_id").references(() => promptAudio.id, { onDelete: "restrict" }),
    aiError: text("ai_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("prompts_tenant_idx").on(t.tenantId, t.name)],
);

export const numberPrompts = pgTable(
  "number_prompts",
  {
    numberId: text("number_id").notNull().references(() => numbers.id, { onDelete: "cascade" }),
    slot: text("slot").notNull(),
    promptId: text("prompt_id").notNull().references(() => prompts.id, { onDelete: "restrict" }),
  },
  (t) => [primaryKey({ columns: [t.numberId, t.slot] }), index("number_prompts_prompt_idx").on(t.promptId)],
);
