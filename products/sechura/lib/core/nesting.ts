/**
 * Walked without recursion, so it is safe on any input. Recursive schemas (a condition, an automation) ask
 * it first: a 1 MB body can nest 100,000 levels, which overflows their own recursion.
 */
export function nestingWithin(v: unknown, max: number): boolean {
  const stack: Array<[unknown, number]> = [[v, 0]];
  while (stack.length) {
    const [x, d] = stack.pop()!;
    if (!x || typeof x !== "object") continue;
    if (d >= max) return false;
    for (const y of Array.isArray(x) ? x : Object.values(x)) stack.push([y, d + 1]);
  }
  return true;
}

/** Deeper than any condition or automation the compilers accept (MAX_DEPTH 5, three or four JSON levels each). */
export const MAX_JSON_NESTING = 64;
