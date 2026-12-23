import { z } from "zod/v4";

/**
 * `boundedArray` for `zod/v4`. The v4 build inside zod 3.25.x allocates an issue per element of an array it will
 * refuse for length (GHSA-mrhx-c7xc-m3w5), so refuse before any element is read.
 */
export function boundedArray<T extends z.ZodType>(element: T, maximum: number, minimum = 0) {
  return z.preprocess((value, ctx) => {
    if (Array.isArray(value) && value.length > maximum) {
      ctx.issues.push({ code: "too_big", origin: "array", maximum, inclusive: true, input: value, continue: false });
      return z.NEVER;
    }
    return value;
  }, z.array(element).min(minimum).max(maximum));
}
