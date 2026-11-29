import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { REDIRECT_PATHS } from "../../src/commands/init/handover.ts";
import { loadManifest } from "../../src/manifest/load.ts";

/**
 * `REDIRECT_PATHS` is the one redirect list. This holds it to what is really there:
 * a provider callback route in a product that the list leaves out is how Fennec's went
 * missing.
 */
const ROOT = join(import.meta.dir, "../../../..");
const CHECKED = ["management", "fennec", "recall", "corsac", "pampas", "library", "communications", "cape"];
/** Admin's and every product's own legs, not a provider's: nothing is registered at Google or Microsoft for them. */
const NOT_A_PROVIDER = /\/api\/auth\/(codefox|email)\/callback$/;
/** Served by Arctic's Auth.js catch-all, so no route file carries the name. */
const CATCH_ALL = "/api/auth/callback/google";

const listed = (id: string): string[] =>
  (REDIRECT_PATHS[id] ?? []).flatMap((r) => [...r.paths, ...(r.standalone ?? [])]);

function routes(productPath: string): string[] {
  const glob = new Bun.Glob("**/app/api/**/callback/route.ts");
  return [...glob.scanSync({ cwd: join(ROOT, productPath) })]
    .filter((f) => !f.includes("node_modules"))
    .map((f) => f.slice(f.indexOf("app/api/") + "app".length).replace(/\/route\.ts$/, ""))
    .filter((path) => !NOT_A_PROVIDER.test(path));
}

describe("every product's redirect paths", () => {
  for (const id of CHECKED) {
    const { name, productPath } = loadManifest(id);
    // The export leaves a product out until it is published; its routes are then not there to read.
    test.skipIf(!existsSync(join(ROOT, productPath)))(`${name}: the list is its real callback routes`, () => {
      const want = [...new Set(listed(id).filter((p) => p !== CATCH_ALL))].sort();
      expect(routes(productPath).sort()).toEqual(want);
    });
  }

  test("Arctic's Google sign-in path has the catch-all that serves it", () => {
    expect(existsSync(join(ROOT, "products/arctic/app/api/auth/[...nextauth]/route.ts"))).toBe(true);
  });
});
