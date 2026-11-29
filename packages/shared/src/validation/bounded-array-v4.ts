import { z } from "zod/v4";

/**
 * `boundedArray` for schemas written against `zod/v4`. The v4 build that ships
 * inside zod 3.25.x predates the early size gate of 4.6.6, so it too allocates
 * an issue per element of an array it will refuse for length
 * (GHSA-mrhx-c7xc-m3w5). Refuse before any element is read. Once the package
 * is on zod 4.6.7 this is still harmless, and the v3 twin
 * (`bounded-array.ts`) goes with the last v3 consumer.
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
