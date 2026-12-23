import { z } from "zod/v3";

export const templatizeBodySchema = z
  .object({
    title: z.string().min(1).optional(),
  })
  .strict();
