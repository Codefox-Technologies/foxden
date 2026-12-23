/**
 * The suite catalog: what `foxden install --list` introduces. Identity (name,
 * descriptor, species, coat) comes from `fox/fox.data.ts`'s generated SPECIES
 * table (the brand package decides); installability from `manifest/load.ts`:
 * compiled in and not `NOT_INSTALLABLE` is exactly what `init` can execute, so
 * this list cannot claim more. Only the one-line summary is authored here. PRD §13 phases the
 * rollout; Pulse has a manifest but it is `operateOnly` (nothing builds its install path yet).
 *
 * The product set itself is the suite's: each row's id is typed `AppId`, and
 * this table, the shared registry (`SUITE_APPS`), the manifests and Admin's
 * feed (`FEED_SUFFIX`) must never disagree.
 */

import type { AppId } from "@codefox/shared/contracts/events.ts";
import { FEED_SUFFIX } from "@codefox/shared/env/suite.ts";
import { TOOL_BACKENDS, SUITE_MCP_SERVER, type McpUpstream } from "@codefox/shared/mcp/connect.ts";
import { plainNameOf } from "./app-names.ts";
import { deepFreeze } from "./manifest/freeze.ts";
import { MANIFEST_FACTS } from "./catalog.data.ts";
import { SPECIES, type Species } from "./fox/fox.data.ts";
import { didYouMean } from "./term/usage.ts";

export type Family = "den" | "machine";

export interface CatalogEntry {
  /** Manifest id, and the id the brand tokens use. */
  id: string;
  /** Directory under `products/`. */
  path: string;
  family: Family;
  summary: string;
  brand: Species | null;
  /** True when `init` can install this product: compiled in and not `NOT_INSTALLABLE`
   *: and, through `withInstallSwitch`, not switched off on this machine. */
  installable: boolean;
  /** Set by `withInstallSwitch` alone: compiled in and installable, but
   * `FOXDEN_DISABLED_PRODUCTS` turns its install off here. */
  disabled?: boolean;
  /** Sizing floor from the manifest's smallest tier, when there is one. */
  sizing: { vcpu: number; ramGb: number; diskGb: number } | null;
  /** Display name, or the id when the brand tokens have no entry. */
  name: string;
  /** The word under the name ("CRM", "Sign"); absent for the machine family. */
  descriptor: string | null;
}

/**
 * The `foxden` MCP (named `codefox` until the product owner renamed it): since
 * the one server a client connects to, reaching every product a person holds. It is
 * not a product (nothing installs it; `foxden install --list` does not print it) but a server on Admin's
 * origin, so `foxden assistant` connects it with Admin's address.
 * `packages/shared/src/mcp/connect.ts` carries the row (`SUITE_MCP_SERVER`).
 */
export const SUITE_GATEWAY: { product: AppId; name: string; path: string } = {
  product: SUITE_MCP_SERVER.app,
  name: SUITE_MCP_SERVER.name,
  path: SUITE_MCP_SERVER.path,
};

/**
 * The per-product MCP doors retired, by the name a client registered each
 * under (`packages/shared/src/mcp/connect.ts`'s upstream rows, which keep those names as
 * the gateway's tool prefixes). `foxden assistant` only uses them to find and remove an entry a
 * client still holds; nothing connects to one.
 */
export const RETIRED_MCP_SERVERS: readonly McpUpstream[] = TOOL_BACKENDS;

/** Order is the order `list` prints: den first, machine under; then install order. */
const PRODUCTS: ReadonlyArray<{
  id: AppId;
  path: string;
  family: Family;
  summary: string;
  /** The brand-tokens id when it differs from the manifest id: Admin
   * (`management` vs `admin`) is the one case; both are named, neither forked. */
  brandId?: string;
}> = [
  {
    id: "recall",
    path: "products/arctic",
    family: "den",
    summary: "Records, transcribes and searches your meetings.",
  },
  {
    id: "fennec",
    path: "products/crm",
    family: "den",
    summary: "Contacts, deals and the pipeline behind them.",
  },
  {
    id: "corsac",
    path: "products/corsac",
    family: "den",
    summary: "Sends documents for signature and seals the result.",
  },
  {
    id: "pampas",
    path: "products/pampas",
    family: "den",
    summary: "Builds forms and collects what people submit.",
  },
  {
    id: "communications",
    path: "products/communications",
    family: "den",
    summary: "A shared inbox for staff and visitor conversations.",
  },
  {
    id: "cape",
    path: "products/cape",
    family: "den",
    summary: "Answers and places your team's phone calls.",
  },
  {
    // Installed by init since the build phase's release 6.
    id: "library",
    path: "products/library",
    family: "den",
    summary: "The company's wiki, versioned docs and files.",
  },
  { id: "growth", path: "products/growth", family: "den", summary: "Email, social posts, outreach, pages and ads, and the results of all of it." },
  { id: "sechura", path: "products/sechura", family: "den", summary: "Boards, automations, approvals and a client portal." },
  {
    // Hosts the `foxden` MCP gateway (SUITE_GATEWAY above).
    id: "management",
    path: "products/admin",
    brandId: "admin",
    family: "machine",
    summary: "People, sign-in, settings and updates, for every app.",
  },
  {
    id: "pulse",
    path: "products/pulse",
    family: "machine",
    summary: "The delivery dashboard clients watch their project through.",
  },
];

const BRAND_BY_ID = new Map(SPECIES.map((s) => [s.id, s]));

/** The two manifest facts every entry needs, from the generated table
 * (`scripts/gen-catalog.ts`). It used to be `loadManifest` per product, which
 * put six YAML parses: ~74 ms in the binary, on every command that touches
 * the catalog, to read a name and a sizing floor. `loadManifest` still answers
 * for the one product a command actually operates. */
function facts(id: string): { installable: boolean; sizing: CatalogEntry["sizing"]; name: string | null } {
  const known = MANIFEST_FACTS[id];
  if (known === undefined) return { installable: false, sizing: null, name: null };
  return { installable: known.installable, sizing: known.sizing, name: known.name };
}

/** Memoised: every input is a compile-time constant, and rebuilding cost ~6 ms
 * a call (four YAML parses). Frozen, not cloned (`manifest/freeze.ts`): the
 * array too, so an in-place `.sort()` fails rather than reordering it. */
let catalogCache: CatalogEntry[] | null = null;

export function catalog(): CatalogEntry[] {
  if (catalogCache !== null) return catalogCache;
  catalogCache = deepFreeze(build());
  return catalogCache;
}

/** The products a person is shown: the ones `foxden install` installs. An `operateOnly` product (Codefox's own, not in
 * the public repository) stays in `catalog()`, so the operate commands still take it by name, but no list, hint,
 * suggestion or completion names it: a public build would otherwise offer a product nobody can install. */
export function listedCatalog(): CatalogEntry[] {
  return catalog().filter((e) => e.installable);
}

function build(): CatalogEntry[] {
  return PRODUCTS.map((product) => {
    const brand = BRAND_BY_ID.get(product.brandId ?? product.id) ?? null;
    const { installable, sizing, name: manifestName } = facts(product.id);
    return {
      ...product,
      brand,
      installable,
      sizing,
      // The brand package owns the name: except for a product it carries as
      // `dormant` (packages/brand/tokens/products.json), which `gen-fox.ts`
      // filters out. Culpeo is installable from this binary while still
      // dormant there, and a row reading `communications` in `foxden install --list` and
      // the init picker is the id leaking into an operator's screen. The
      // manifest's `name` is the same word the registry carries, so it is the
      // second source, not a third. Flipping `dormant` is the brand-side fix
      // and makes this fall back to nothing again.
      name: brand?.displayName ?? manifestName ?? product.id,
      descriptor: brand?.descriptor ?? null,
    };
  });
}

/** The suite's identity plane: the product whose Admin the others pair with. */
export const ADMIN_APP_ID: AppId = "management";

/**
 * The products `foxden install` pairs with the customer's Admin, id to the suffix of
 * its feed secret in Admin's `.env` (`FEED_SECRET_<SUFFIX>`, `<SUFFIX>_ORIGIN`).
 * Derived, not listed: a product on Admin's feed (`FEED_SUFFIX`, shared) that
 * this binary can install. Admin is not on its own feed, and Pulse is
 * operate-only, so neither appears. Lazy and memoised like `productAliases`.
 */
let pairableCache: Readonly<Record<string, string>> | null = null;

export function adminPairable(): Readonly<Record<string, string>> {
  if (pairableCache !== null) return pairableCache;
  const out: Record<string, string> = {};
  for (const [id, suffix] of Object.entries(FEED_SUFFIX)) {
    if (id !== ADMIN_APP_ID && suffix !== undefined && MANIFEST_FACTS[id]?.installable === true) out[id] = suffix;
  }
  pairableCache = Object.freeze(out);
  return pairableCache;
}

/** The words an operator may type beyond a manifest id. ONE table for all three
 * call sites: with two, `list arctic` worked while `--product arctic status`
 * did not. Descriptors are derived: a printed name must be an accepted word. */
const EXPLICIT_ALIASES: Readonly<Record<string, string>> = {
  admin: "management",
  arctic: "recall",
};

/** Lazy and memoised: as a module-load IIFE every importer paid a full
 * `catalog()`: ~30 ms at import vs ~0.3 ms, on a 40 ms startup budget. */
let aliasCache: Readonly<Record<string, string>> | null = null;

export function productAliases(): Readonly<Record<string, string>> {
  if (aliasCache !== null) return aliasCache;
  const aliases: Record<string, string> = {};
  for (const entry of catalog()) {
    if (entry.descriptor) aliases[entry.descriptor.toLowerCase()] = entry.id;
  }
  for (const entry of catalog()) aliases[plainName(entry.id).toLowerCase()] = entry.id;
  // Frozen, not merely `Readonly<>`: the table is shared between callers.
  aliasCache = Object.freeze({ ...aliases, ...EXPLICIT_ALIASES });
  return aliasCache;
}

/** The manifest id `word` names: id, alias or display name; null if none.
 * Case- and space-insensitive: a person typed it. */
export function canonicalProductId(word: string): string | null {
  const needle = word.trim().toLowerCase();
  if (!needle) return null;
  const entries = catalog();
  if (entries.some((e) => e.id === needle)) return needle;
  const aliased = productAliases()[needle];
  if (aliased !== undefined && entries.some((e) => e.id === aliased)) return aliased;
  return entries.find((e) => e.name.toLowerCase() === needle)?.id ?? null;
}

/** Every word `canonicalProductId` accepts for a listed product, for "did you mean" and error lists. */
export function productWords(): string[] {
  const entries = listedCatalog();
  const words = new Set<string>();
  for (const entry of entries) {
    words.add(entry.id);
    words.add(entry.name.toLowerCase());
  }
  for (const [alias, id] of Object.entries(productAliases())) {
    if (entries.some((e) => e.id === id)) words.add(alias);
  }
  return [...words];
}

/** The name an app goes by on every screen: Customers (`app-names.ts`). */
export function plainName(id: string): string {
  return plainNameOf(id, catalog().find((e) => e.id === id)?.name ?? id);
}

/** The plain name with the product's own beside it, where a person meets the app for the first time: "Customers (Fennec)". */
export function fullName(id: string): string {
  const own = catalog().find((e) => e.id === id)?.name ?? id;
  const plain = plainName(id);
  return plain === own ? own : `${plain} (${own})`;
}

/** The word to type for an app, as every hint prints it: its plain name in lower case. */
export function displayWord(id: string): string {
  const word = plainName(id).toLowerCase();
  return canonicalProductId(word) === id ? word : id;
}

/** The operator's (or a distribution's) install switch: a product named here is
 * not offered or accepted by `foxden install`, and `foxden install --list` says why. Runtime,
 * not compiled in: `NOT_INSTALLABLE` is the founder's ruling and this cannot
 * turn it back on. Operate commands ignore it: an installed product keeps its
 * `status`, `update`, `backup`, … */
const DISABLED_PRODUCTS_ENV = "FOXDEN_DISABLED_PRODUCTS";

/** The ids `FOXDEN_DISABLED_PRODUCTS` names (comma- or space-separated, any word
 * `canonicalProductId` takes), or a usage error naming the word it cannot place. */
export function disabledProducts(env: Readonly<Record<string, string | undefined>>): { ids: string[] } | { error: string } {
  const words = (env[DISABLED_PRODUCTS_ENV] ?? "").split(/[\s,]+/).filter((w) => w !== "");
  const ids: string[] = [];
  for (const word of words) {
    const id = canonicalProductId(word);
    if (id === null) {
      const near = didYouMean(word.toLowerCase(), productWords());
      return {
        error:
          `foxden: ${DISABLED_PRODUCTS_ENV} names "${word}", which is not an app.` +
          (near ? ` Did you mean \`${near}\`?` : "") +
          `\n  → the apps: ${productWordsHint(listedCatalog().map((e) => e.id))}.`,
      };
    }
    if (!ids.includes(id)) ids.push(id);
  }
  return { ids };
}

/** `entries` with the switch applied: a switched-off product is not installable and says so. */
export function withInstallSwitch(entries: readonly CatalogEntry[], off: readonly string[]): CatalogEntry[] {
  return entries.map((e) => (e.installable && off.includes(e.id) ? { ...e, installable: false, disabled: true } : e));
}

/** The one line naming the switch and the way back, for `list` and `init`. */
export function switchedOffLine(name: string): string {
  return `${name} is switched off here by ${DISABLED_PRODUCTS_ENV}; take it off that list to install it`;
}

/** The apps as a person types them. Every refusal prints this one string. `init` passes its installable ids instead, so
 * it never lists an app it refuses. */
export function productWordsHint(
  ids: readonly string[] = Object.keys(MANIFEST_FACTS).filter((id) => MANIFEST_FACTS[id]!.installable),
): string {
  return ids.map(displayWord).join(", ");
}
