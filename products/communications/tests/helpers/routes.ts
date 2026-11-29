import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";

/**
 * The HTTP routes this product serves, read off the filesystem.
 *
 * Shared by the two gates that police route inventories — `api-docs.test.ts`
 * (the guide names every route) and `openapi.test.ts` (the generated
 * description names every route). One walker, because two copies of this glob
 * would drift apart and each gate would then police a different filesystem.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * `METHOD /api/path` → the file that serves it. Next's `[id]` becomes `:id`;
 * `openApiPath` converts to `{id}`.
 */
export function routesOnDisk(): Map<string, string> {
  const found = new Map<string, string>();
  const files = globSync("app/api/**/route.ts", { cwd: ROOT }).sort();
  expect(files.length, "no route files found — the glob is stale").toBeGreaterThan(20);
  for (const file of files) {
    const route = `/${file.slice("app/".length, -"/route.ts".length)}`.replace(
      /\[(?:\.\.\.)?([a-z0-9_]+)\]/gi,
      ":$1",
    );
    for (const m of readFileSync(path.join(ROOT, file), "utf8").matchAll(
      /export\s+(?:async\s+function|const)\s+(GET|POST|PATCH|PUT|DELETE)\b/g,
    )) {
      found.set(`${m[1]} ${route}`, file);
    }
  }
  return found;
}

/** `GET /api/staff/:id` → `GET /api/staff/{id}`, the way OpenAPI writes a path. */
export function openApiPath(route: string): string {
  return route.replace(/:([a-z0-9_]+)/gi, "{$1}");
}
