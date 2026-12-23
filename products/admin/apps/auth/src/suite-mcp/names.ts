import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";

/**
 * `<prefix>_<tool>`. The prefix is the name people say (`arctic`, not `recall`) and carries no underscore, so
 * the first `_` always separates prefix from tool. A name that breaks MCP's rule is left out, never shortened,
 * which would need a reverse map to route.
 */

const TOOL_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export interface SuiteProduct {
  app: AppId;
  prefix: string;
}

export const SUITE_PRODUCTS: readonly SuiteProduct[] = [
  { app: "recall", prefix: "arctic" },
  { app: "fennec", prefix: "fennec" },
  { app: "corsac", prefix: "corsac" },
  { app: "pampas", prefix: "pampas" },
  { app: "library", prefix: "library" },
  { app: "cape", prefix: "cape" },
  { app: "sechura", prefix: "sechura" },
  { app: "growth", prefix: "growth" },
  { app: "pulse", prefix: "pulse" },
  { app: "management", prefix: "admin" },
  { app: "communications", prefix: "culpeo" },
];

export function prefixFor(app: AppId): string | null {
  return SUITE_PRODUCTS.find((p) => p.app === app)?.prefix ?? null;
}

export function productName(app: AppId): string {
  return SUITE_APPS.find((a) => a.id === app)?.name ?? app;
}

/** The display name, or the prefix when that name is two words. */
export function mountName(product: SuiteProduct): string {
  const name = productName(product.app).toLowerCase();
  return /^[a-z]+$/.test(name) ? name : product.prefix;
}

/** `<prefix>_<tool>`, or null when the result breaks MCP's name rule. */
export function namespacedName(prefix: string, tool: string): string | null {
  const name = `${prefix}_${tool}`;
  return TOOL_NAME_RE.test(name) ? name : null;
}

export function routeName(name: string): { product: SuiteProduct; tool: string } | null {
  const cut = name.indexOf("_");
  if (cut <= 0 || cut === name.length - 1) return null;
  const prefix = name.slice(0, cut);
  const product = SUITE_PRODUCTS.find((p) => p.prefix === prefix);
  return product ? { product, tool: name.slice(cut + 1) } : null;
}

/**
 * The gateway writes its row of every call as Admin's (so a total counts each call once) under its own name
 * for the tool, whose prefix names the product; a product's own row already names its app.
 */
export function callApp(app: AppId, tool: string): AppId {
  return app === "management" ? (routeName(tool)?.product.app ?? app) : app;
}
