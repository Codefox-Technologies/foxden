import { z } from "zod/v3";
import { AppError } from "@/lib/errors";

export const EMBED_JSON_BYTES = 512 * 1024; // the mark image travels as a data: URL

export const embedPathSchema = z.object({ id: z.string().uuid() }).strict();
const copy = (max: number) => z.string().max(max).optional();
export const embedSettingsInputSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  allowedOrigins: z.array(z.string().max(300)).max(100).optional(),
  title: z.string().max(60).nullable().optional(),
  greeting: copy(120),
  introHeading: copy(80),
  introBody: copy(300),
  startLabel: copy(40),
  waitingLine: copy(160),
  resolvedLine: copy(160),
  workingLine: copy(160),
  emailField: z.enum(["optional", "required", "hidden"]).optional(),
  accent: z.string().max(7).nullable().optional(),
  launcherPosition: z.enum(["right", "left"]).optional(),
  markImage: z.string().max(400_000).nullable().optional(),
  copy: z.record(z.string().max(300)).optional(),
}).strict();

// The MCP form: the HTTP body plus the inbox `id` that travels in the path. `markImage` stays in the schema, but
// the MCP transport caps a whole request body at 64 KiB (`MAX_JSON_BYTES`), so a mark of any size worth having
// still has to be set in Settings — the cap refuses it with a 413 before the schema is reached.
export const embedSettingsToolInputSchema = embedSettingsInputSchema.extend({ id: z.string().uuid() });

export function parseEmbedSettingsInput(value: unknown): z.infer<typeof embedSettingsInputSchema> {
  const result = embedSettingsInputSchema.safeParse(value);
  if (!result.success) throw new AppError("invalid_embed_settings", 400, "Supply the revision you last read and only the widget's fields, each within its length.");
  return result.data;
}
