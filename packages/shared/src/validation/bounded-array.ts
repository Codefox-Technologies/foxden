import { z } from "zod/v3";

/**
 * Zod 3 checks .max() but still parses every element after the array is too
 * large. Reject that input before element validation can allocate issues.
 * This backports the early size gate used by Zod 4.6.6 for constrained arrays
 * (GHSA-mrhx-c7xc-m3w5), without changing the suite's Zod 3 schema contract.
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
