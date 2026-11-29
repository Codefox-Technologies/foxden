/**
 * The `next.config` half of the symlink trap, written once.
 *
 * `packages/shared` (and `packages/brand`) are committed symlinks out of a
 * product's directory. Two consequences reach the bundler, and nine products
 * used to hand-write the answer to both:
 *
 *  1. Turbopack refuses to compile through an alias that escapes its inferred
 *     root, so the root is pinned to the repo. Only when `packages/shared` is
 *     the symlink: in Docker and in a standalone checkout the directory is
 *     real (the context is materialised with symlinks dereferenced) and the
 *     default root holds.
 *  2. A symlinked module resolves its imports from its REAL directory, whose
 *     ancestors hold none of this app's node_modules, so a peer the shared
 *     package imports (zod, jose, drizzle-orm...) is pointed at the copy the
 *     app installs. This is the vitest `symlinkAliases` story, for the bundle
 *     instead of the tests (`../testing/vitest-aliases.ts`).
 *
 * Why a `.cjs` in `src/build/`, not a sibling of `symlinkAliases` in
 * `testing/`: this is runtime build configuration, not test setup, and it has
 * to load from both `next.config.mjs` (Node, no TypeScript) and `next.config.ts`
 * (which Next transpiles to CommonJS or ESM depending on the product's
 * `"type"`). A CommonJS file with only node builtins loads under every one of
 * those, and `exports.name =` assignments keep its names visible to Node's
 * ESM-from-CJS import. The pin lists below are mirrored in
 * `testing/vitest-aliases.ts` (a CJS `require` cannot be inlined into the ESM
 * bundle vitest builds for a `"type": "module"` product's config), and the
 * parity test fails the two drifting apart.
 *
 *   import { nextSymlinkConfig } from "./packages/shared/src/build/next-symlink.cjs";
 *   const sym = nextSymlinkConfig({ pins: ["zod", "jose"] });
 *   // ...
 *   ...(sym.linked ? { turbopack: sym.turbopack } : {})
 *
 * A next.config or an integration vitest config never writes the block by
 * hand again.
 */

"use strict";

const { existsSync, lstatSync } = require("node:fs");
const { join, resolve } = require("node:path");

/** Every peer `@codefox/shared` declares. Its package.json is the source of
 *  truth; the parity test fails a drift between the two. */
const SYMLINK_PEER_PINS = [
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
const SYMLINK_CORE_PINS = ["react", "react-dom", "next"];

/**
 * @param {{
 *   dir?: string,
 *   linkedIn?: string,
 *   root?: string,
 *   pins?: readonly string[],
 * }} [options]
 *   `dir`: the app directory that owns node_modules (default: the cwd Next
 *   runs in). `linkedIn`: where the `packages/shared` symlink sits, when that
 *   is not `dir` (Admin's is two levels up). `root`: the repo root to pin
 *   when linked (default: two levels above `dir`). `pins`: the packages to
 *   point at this app's copy. Pass it: the lists differ by what each product
 *   installs and reaches. Left out it is every `SYMLINK_PEER_PINS` entry the
 *   app has installed, so a new product starts with the whole story.
 */
function nextSymlinkConfig(options = {}) {
  const dir = options.dir ?? process.cwd();
  const linkedIn = options.linkedIn ?? dir;
  let linked = false;
  try {
    linked = lstatSync(join(linkedIn, "packages", "shared")).isSymbolicLink();
  } catch {}
  const names =
    options.pins ??
    SYMLINK_PEER_PINS.filter((name) => existsSync(join(dir, "node_modules", name)));
  const resolveAlias = {};
  for (const name of names) resolveAlias[name] = `./node_modules/${name}`;
  const root = linked ? (options.root ?? resolve(dir, "..", "..")) : undefined;
  return {
    linked,
    /** The repo root when linked, otherwise undefined. */
    root,
    /** The `turbopack.resolveAlias` record. */
    resolveAlias,
    /** `{ root, resolveAlias }` when linked, `{}` otherwise: what a product
     *  that only aliases under the symlink spreads into `turbopack`. */
    turbopack: linked ? { root, resolveAlias } : {},
  };
}

exports.SYMLINK_PEER_PINS = SYMLINK_PEER_PINS;
exports.SYMLINK_CORE_PINS = SYMLINK_CORE_PINS;
exports.nextSymlinkConfig = nextSymlinkConfig;
