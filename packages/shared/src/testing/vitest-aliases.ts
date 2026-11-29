/**
 * The vitest alias block every product writes for its committed package
 * symlinks, written once.
 *
 * `packages/shared` and `packages/brand` are in-repo symlinks, and a
 * symlinked module resolves its imports from its REAL directory, where there
 * are no node_modules (AGENTS.md, "the suite look", traps). So every
 * product's vitest points `@codefox/shared` at the source its tsconfig paths
 * point at, and pins the packages those symlinked files import to the app's
 * own copies: two copies of react break hooks, and two copies of drizzle-orm
 * typecheck as two different types.
 *
 * That block was nine hand-kept copies of the same story, and they had
 * already drifted: five products pin zod and three do not, which means the
 * other three load shared's own dev copy at test time, a second runtime copy
 * of exactly the kind the pins exist to stop. This is the one copy. A
 * vitest config reaches it through its own symlink, at config-load time
 * (vitest bundles the config's relative imports, so the symlinked TS is
 * inlined; only node builtins are imported here, on purpose):
 *
 *   import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";
 *   // ...
 *   resolve: { alias: symlinkAliases({ dir: __dirname }) }
 *
 * A pin is emitted only when this app actually installs the package
 * (`existsSync` at config-load time). The pin's whole job is "this app's
 * copy", and a pin to a copy that does not exist would shadow a resolution
 * that works. Which packages exist is why the nine configs never carried
 * the same list, and why the guard is not a nicety: Admin installs no
 * @node-rs/argon2, Arctic no drizzle-orm, Cloud no next-auth, and the
 * document parsers only Library and Pampas.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

export interface SymlinkAliasesOptions {
  /** The app directory: the one that owns node_modules and the packages/
   *  symlinks. */
  dir: string;
  /** Where the tsconfig `@/*` path points. Admin and Fennec map `@` into
   *  ./src; every other product maps it at itself. Defaults to `dir`. */
  at?: string;
  /** Emit the `@brand` alias, for the products whose tsconfig carries
   *  `@brand/*` (Admin, Arctic, Fennec). Defaults to false. */
  brand?: boolean;
  /** The shared peers to pin, when not all of them. Defaults to every
   *  `SYMLINK_PEER_PINS` entry the app installs. Fennec's integration config
   *  passes none: a drizzle-orm alias bypasses the package's `exports`, which
   *  splits `TransactionRollbackError` across two module copies and breaks
   *  `tx.rollback()` in its tests. */
  peers?: readonly string[];
}

/** Every peer `@codefox/shared` declares. Its package.json is the source of
 *  truth; this list must never drift from it, nor from
 *  `build/next-symlink.cjs`'s copy (that file
 *  is CommonJS for next.config, and a CJS `require` cannot be inlined into the
 *  ESM bundle vitest makes of a `"type": "module"` product's config). */
export const SYMLINK_PEER_PINS: readonly string[] = [
  "drizzle-orm",
  "jose",
  "next-auth",
  "zod",
  "@node-rs/argon2",
  "file-type",
  "mammoth",
  "unpdf",
];

/** The packages the brand suite imports from its real directory: react and
 *  its renderer, and `next/link`, which the `next` prefix pin covers. */
export const SYMLINK_CORE_PINS: readonly string[] = [
  "react",
  "react-dom",
  "next",
];

/** The vitest `resolve.alias` record for one product's unit config. */
export function symlinkAliases(
  options: SymlinkAliasesOptions,
): Record<string, string> {
  const { dir, at, brand, peers = SYMLINK_PEER_PINS } = options;
  const alias: Record<string, string> = {
    "@": at ?? dir,
    "@codefox/shared": join(dir, "packages", "shared", "src"),
  };
  if (brand) alias["@brand"] = join(dir, "packages", "brand");
  for (const name of [...SYMLINK_CORE_PINS, ...peers]) {
    const local = join(dir, "node_modules", name);
    if (existsSync(local)) alias[name] = local;
  }
  return alias;
}
