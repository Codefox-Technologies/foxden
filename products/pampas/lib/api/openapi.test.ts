import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildOpenApiDocument } from "./openapi";

const BASE = "https://forms.example.com";

const VERBS = ["get", "post", "patch", "put", "delete"] as const;

/**
 * The full /api/v1 path inventory (plan 9 Tasks 4–6 plus this route). The
 * exact-equality assertions below force every shipped route to register here
 * — and the filesystem walk forces this list to match the handlers on disk.
 */
const EXPECTED_PATHS = [
  "/api/v1/forms", "/api/v1/forms/{id}", "/api/v1/forms/{id}/definition",
  "/api/v1/forms/{id}/publish", "/api/v1/forms/{id}/unpublish",
  "/api/v1/forms/{id}/responses", "/api/v1/forms/{id}/responses/{rid}",
  "/api/v1/forms/{id}/summary", "/api/v1/forms/{id}/exports", "/api/v1/exports/{id}",
  "/api/v1/forms/{id}/recipients", "/api/v1/forms/{id}/reminders",
  "/api/v1/forms/{id}/destinations", "/api/v1/forms/{id}/destinations/{did}",
  "/api/v1/forms/{id}/deliveries", "/api/v1/openapi.json",
].sort();

/** The shipped methods on each path — the handler exports, verb for verb. */
const EXPECTED_METHODS: Record<string, string[]> = {
  "/api/v1/forms": ["get", "post"],
  "/api/v1/forms/{id}": ["get"],
  "/api/v1/forms/{id}/definition": ["put"],
  "/api/v1/forms/{id}/publish": ["post"],
  "/api/v1/forms/{id}/unpublish": ["post"],
  "/api/v1/forms/{id}/responses": ["get"],
  "/api/v1/forms/{id}/responses/{rid}": ["get", "delete"],
  "/api/v1/forms/{id}/summary": ["get"],
  "/api/v1/forms/{id}/exports": ["post"],
  "/api/v1/exports/{id}": ["get"],
  "/api/v1/forms/{id}/recipients": ["get", "post"],
  "/api/v1/forms/{id}/reminders": ["post"],
  "/api/v1/forms/{id}/destinations": ["get"],
  "/api/v1/forms/{id}/destinations/{did}": ["patch"],
  "/api/v1/forms/{id}/deliveries": ["get"],
  "/api/v1/openapi.json": ["get"],
};


// The generated document is plain data; the tests walk it structurally.
type Param = { name?: string; in?: string; description?: string; schema?: { description?: string } };
type Op = {
  security?: unknown;
  description?: string;
  parameters?: Param[];
  requestBody?: { content?: Record<string, { schema?: { properties?: Record<string, unknown> } }> };
  responses?: Record<string, { content?: Record<string, { schema?: unknown }> }>;
};
const doc = buildOpenApiDocument(BASE);
const paths = doc.paths as Record<string, Record<string, Op>>;
const opsOf = (item: Record<string, Op>): [string, Op][] =>
  VERBS.filter((v) => item[v] !== undefined).map((v) => [v, item[v]]);

/** Every route.ts under app/api/v1 → its /api/v1 path ([seg] → {seg}), Next's own mapping. */
function routePathsUnder(dir: string, prefix: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...routePathsUnder(path.join(dir, entry.name), `${prefix}/${entry.name}`));
    else if (entry.name === "route.ts") out.push(prefix.replace(/\[([^\]]+)\]/g, "{$1}"));
  }
  return out;
}

describe("buildOpenApiDocument", () => {
  it("emits OpenAPI 3.1 with the API metadata and the given base URL", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.info).toMatchObject({ title: "Pampas Forms API", version: "1.0.0" });
    expect(doc.servers).toEqual([{ url: BASE }]);
  });

  it("documents exactly the expected paths", () => {
    expect(Object.keys(paths).sort()).toEqual(EXPECTED_PATHS);
  });

  it("matches the route handlers on disk (filesystem walk of app/api/v1/**/route.ts)", () => {
    const apiDir = fileURLToPath(new URL("../../app/api/v1", import.meta.url));
    expect(routePathsUnder(apiDir, "/api/v1").sort()).toEqual(EXPECTED_PATHS);
  });

  it("documents exactly the shipped methods on each path", () => {
    expect(Object.keys(EXPECTED_METHODS).sort()).toEqual(EXPECTED_PATHS); // inventory self-check
    for (const [p, methods] of Object.entries(EXPECTED_METHODS)) {
      const got = opsOf(paths[p]).map(([verb]) => verb);
      expect(got.sort(), p).toEqual([...methods].sort());
    }
  });

  it("requires the bearer API key on every operation, with a Problem 401", () => {
    for (const [p, item] of Object.entries(paths)) {
      for (const [verb, op] of opsOf(item)) {
        const at = `${verb.toUpperCase()} ${p}`;
        expect(op.security, at).toEqual([{ bearerAuth: [] }]);
        const res401 = op.responses?.["401"];
        expect(res401, at).toBeDefined();
        expect(res401?.content?.["application/problem+json"]?.schema, at).toMatchObject({
          $ref: "#/components/schemas/Problem",
        });
      }
    }
  });
});
