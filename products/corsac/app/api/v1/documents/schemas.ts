import { z } from "zod/v3";

/** Multipart text fields on POST /documents; the PDF arrives as the `file` part.
 *  No `kind` — POST /templates is the sanctioned template-creation path. */
export const createDocumentFieldsSchema = z.object({
  title: z.string().min(1),
  test_mode: z.enum(["true", "false"]).optional(),
  /** The record in another suite app it was made for, as `source` on a template's documents: all three, or none. */
  source_app: z.string().optional(),
  source_kind: z.string().optional(),
  source_id: z.string().optional(),
});
