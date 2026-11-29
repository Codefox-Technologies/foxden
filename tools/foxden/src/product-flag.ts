/**
 * `--product <id>` parsing, alone in a leaf module with no imports of its own.
 *
 * It lives apart from `product.ts` because `main.ts` calls `splitProduct` on
 * EVERY invocation: including `--help` and every refusal, to find the first
 * positional. `product.ts` reaches `resolve-product.ts`, and through it
 * `@clack/prompts`, `zod` and the YAML manifest loader: ~90 ms of module
 * evaluation to split a string that needs none of them. `product.ts` re-exports
 * what is here, so callers that want the whole thing are unaffected.
 */

export const DEFAULT_PRODUCT = "recall";

export interface ProductArgs {
  id: string;
  /** `args` with `--product <id>` removed. */
  rest: string[];
}

export function splitProduct(args: readonly string[]): ProductArgs {
  const rest: string[] = [];
  let id = DEFAULT_PRODUCT;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--product") {
      const value = args[++i];
      if (value !== undefined) id = value;
    } else if (arg.startsWith("--product=")) {
      id = arg.slice("--product=".length);
    } else {
      rest.push(arg);
    }
  }
  return { id, rest };
}
