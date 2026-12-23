import { z } from "zod/v3";

/**
 * Zod 3 checks .max() but still parses every element of an array that is too large. Refuse it before element
 * validation can allocate issues (GHSA-mrhx-c7xc-m3w5).
 */
export function boundedArray<T extends z.ZodTypeAny>(element: T, maximum: number, minimum = 0) {
  return z.preprocess((value, ctx) => {
    if (Array.isArray(value) && value.length > maximum) {
      const issue = {
        code: z.ZodIssueCode.too_big,
        // Zod 4 calls this origin; Zod 3 reads type.
        origin: "array" as const,
        type: "array" as const,
        maximum,
        inclusive: true,
        exact: false,
        fatal: true,
      };
      ctx.addIssue(issue);
      return z.NEVER;
    }
    return value;
  }, z.array(element).min(minimum).max(maximum));
}
