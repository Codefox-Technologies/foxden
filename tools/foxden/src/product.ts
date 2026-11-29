/**
 * Which product a command is about. `--product <id>` names it; absent, the
 * default is the only product this build can operate. An unknown id is refused
 * against the same list `foxden list` derives installability from.
 * Commands call this FIRST and parse the rest, so `--product`'s value is never
 * mistaken for a positional (a service name, a config key).
 */
import { operableProductId, unknownProductRefusal } from "./commands/resolve-product.ts";
import { splitProduct } from "./product-flag.ts";
import { resolveTarget, type Target } from "./target.ts";
import type { Capabilities, Env } from "./term/capabilities.ts";
import { failJson } from "./term/json.ts";

// The flag parser itself is a leaf module (main.ts loads it on every invocation
// and must not drag this file's imports along); re-exported so callers of
// product.ts still find it here.
export { DEFAULT_PRODUCT, splitProduct, type ProductArgs } from "./product-flag.ts";

/** Box (`--host`) and product flag together, either refusal printed on stderr
 * rather than thrown: the shape every `run` wants. `rest` has both flags
 * removed. A mistyped `--product` is refused here, before any connection; WHICH
 * product runs is decided once, by `resolve-product.ts`'s `resolveProduct`
 * (which also reads `FOXDEN_PRODUCT` and the box), so no manifest is returned. */
export function productOrRefuse(
  args: readonly string[],
  caps: Capabilities,
  env: Env,
): { rest: string[]; target: Target } | null {
  try {
    const target = resolveTarget(args, env, caps.platform);
    const { id, rest } = splitProduct(target.rest);
    if (operableProductId(id) === null) throw new Error(unknownProductRefusal(id));
    return { rest, target };
  } catch (err) {
    // Where a `--json` caller most often got prose on stderr and empty stdout.
    // One refusal helper: the card on a terminal, the document under --json.
    failJson(args.includes("--json"), (err as Error).message, { caps });
    return null;
  }
}
