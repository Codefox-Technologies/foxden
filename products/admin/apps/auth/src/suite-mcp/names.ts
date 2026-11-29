import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";

/**
 * How the `foxden` gateway names a product's tools: `<prefix>_<tool>`.
 *
 * The prefix is the product's short name as people say it (`arctic`, not the
 * app id `recall`; `admin`, not `management`). Prefixes carry no underscore, so
 * the first `_` in a gateway name always separates prefix from tool — routing
 * never has to guess, and a tool named `list_notes` stays `fennec_list_notes`.
 *
 * MCP's tool-name rule is `^[a-zA-Z0-9_-]{1,64}$`. Today's longest is
 * `fennec_set_pipeline_pulse_handoff_stage` (39). A name that would not fit is
 * left out of the listing rather than shortened: a shortened name would need a
 * reverse map to route, and `names.test.ts` fails the build on any committed
 * tool (the seven `mcp-contract.json` files) that would be dropped — so the day
 * one appears, it is a decision in review, not a silent gap.
 */

export const TOOL_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export interface SuiteProduct {
  app: AppId;
  prefix: string;
}

/**
 * A product with its own MCP server that the gateway deliberately does not carry, and why.
 *
 * `names.test.ts` asserts that every row of `MCP_SERVERS` is either prefixed below or named here, so a product
 * joining the fleet cannot be silently skipped by `planReach` — which is what the assertion was written for.
 * An entry here is a decision somebody can disagree with in review; an absence was a bug.
 */
export const NOT_ON_THE_GATEWAY: Readonly<Partial<Record<AppId, string>>> = {
  // Empty, and the test below is what keeps it honest rather than decorative: a fleet server with neither a
  // prefix above nor a line here fails, so the next product to join cannot be skipped by `planReach` without
  // somebody writing down why.
  //
  // Culpeo held the only entry this ever had, for one afternoon on 2026-10-30: its tool names were
  // dot-separated (`conversations.message.send`) where a gateway name is `<prefix>_<tool>` matched against
  // `TOOL_NAME_RE`, which allows no dot, so every one of its tools would have been dropped from the listing.
  // Renaming all 55 to the fleet's verb-first snake_case was the fix, and it was free because nothing was
  // connected to it yet — a key could not be minted without shell access until that same day.
};

/** Ordered as the listing is: den products first, then Pulse, then Admin. */
export const SUITE_PRODUCTS: readonly SuiteProduct[] = [
  { app: "recall", prefix: "arctic" },
  { app: "fennec", prefix: "fennec" },
  { app: "corsac", prefix: "corsac" },
  { app: "pampas", prefix: "pampas" },
  { app: "library", prefix: "library" },
  // CC-25: Cape Calls, reached like the rest — a live `cape` grant, an app_identities link, CAPE_ORIGIN (or the apex).
  { app: "cape", prefix: "cape" },
  { app: "pulse", prefix: "pulse" },
  { app: "management", prefix: "admin" },
  { app: "communications", prefix: "culpeo" },
];

export function prefixFor(app: AppId): string | null {
  return SUITE_PRODUCTS.find((p) => p.app === app)?.prefix ?? null;
}

/** The product's display name — `Arctic`, `Fennec`, … `Admin`. */
export function productName(app: AppId): string {
  return SUITE_APPS.find((a) => a.id === app)?.name ?? app;
}

/** `<prefix>_<tool>`, or null when the result breaks MCP's name rule. */
export function namespacedName(prefix: string, tool: string): string | null {
  const name = `${prefix}_${tool}`;
  return TOOL_NAME_RE.test(name) ? name : null;
}

/** Split a gateway name back into its product and the upstream's own tool name. */
export function routeName(name: string): { product: SuiteProduct; tool: string } | null {
  const cut = name.indexOf("_");
  if (cut <= 0 || cut === name.length - 1) return null;
  const prefix = name.slice(0, cut);
  const product = SUITE_PRODUCTS.find((p) => p.prefix === prefix);
  return product ? { product, tool: name.slice(cut + 1) } : null;
}

/**
 * The app a recorded call ran in. The gateway writes its row of every call as Admin's (`management`, so a total
 * counts each call once) under its own name for the tool, so a `fennec_*` row read "Admin" on Assistant calls. Its
 * prefix names the product; the gateway's own tools (`foxden_*`) and Admin's are Admin's, and a product's own row
 * already names its app.
 */
export function callApp(app: AppId, tool: string): AppId {
  return app === "management" ? (routeName(tool)?.product.app ?? app) : app;
}
