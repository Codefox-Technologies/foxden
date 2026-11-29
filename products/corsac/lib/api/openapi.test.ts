import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildOpenApiDocument } from "./openapi";

const BASE = "https://sign.example.com";

const VERBS = ["get", "post", "patch", "put", "delete"] as const;

/**
 * The full §8 path inventory: Tasks 2–4's sixteen plus Task 7's four webhook
 * paths — the exact-equality assertion below forces every shipped route to
 * register here.
 */
const EXPECTED_PATHS: Record<string, string[]> = {
  "/documents": ["get", "post"],
  "/documents/{id}": ["get", "delete"],
  "/documents/{id}/send": ["post"],
  "/documents/{id}/void": ["post"],
  "/documents/{id}/download": ["get"],
  "/documents/{id}/certificate": ["get"],
  "/documents/{id}/audit-log": ["get"],
  "/documents/{id}/recipients": ["post"],
  "/documents/{id}/fields": ["post"],
  "/documents/{id}/templatize": ["post"],
  "/recipients/{id}": ["patch"],
  "/recipients/{id}/signing-url": ["get"],
  "/templates": ["get", "post"],
  "/templates/{id}": ["get", "patch", "delete"],
  "/templates/{id}/documents": ["post"],
  "/templates/{id}/bulk-send": ["post"],
  "/bulk-batches/{id}": ["get"],
  "/templates/{id}/direct-link": ["post", "delete"],
  "/webhooks": ["get", "post"],
  "/webhooks/{id}": ["get", "delete"],
  "/webhooks/{id}/rotate-secret": ["post"],
  "/webhooks/{id}/deliveries": ["get"],
  "/me": ["get"],
};

/** Routes wrapped in withIdempotency — §8: Idempotency-Key honored on create/send. */
const IDEMPOTENCY_KEY_OPS: [string, string][] = [
  ["/documents", "post"],
  ["/documents/{id}/send", "post"],
  ["/documents/{id}/recipients", "post"],
  ["/documents/{id}/fields", "post"],
  ["/documents/{id}/templatize", "post"],
  ["/recipients/{id}", "patch"],
  ["/templates", "post"],
  ["/templates/{id}", "patch"],
  ["/templates/{id}/documents", "post"],
  ["/templates/{id}/bulk-send", "post"],
];

// The generated document is plain data; the test walks it structurally.
type Op = {
  security?: unknown;
  description?: string;
  parameters?: { name?: string; in?: string }[];
  responses?: Record<string, { content?: Record<string, { schema?: unknown }> }>;
};
const doc = buildOpenApiDocument(BASE);
const paths = doc.paths as Record<string, Record<string, Op>>;
const opsOf = (item: Record<string, Op>): [string, Op][] =>
  VERBS.filter((v) => item[v] !== undefined).map((v) => [v, item[v]]);

describe("buildOpenApiDocument", () => {
  it("emits OpenAPI 3.1 with the API metadata and the given base URL", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.info).toMatchObject({ title: "Corsac Sign API", version: "1.0.0" });
    expect(doc.servers).toEqual([{ url: `${BASE}/api/v1` }]);
  });

  it("documents exactly the §8 paths shipped so far (openapi.json excluded)", () => {
    expect(Object.keys(paths).sort()).toEqual(Object.keys(EXPECTED_PATHS).sort());
  });

  it("documents exactly the shipped methods on each path", () => {
    for (const [path, methods] of Object.entries(EXPECTED_PATHS)) {
      const got = opsOf(paths[path]).map(([verb]) => verb);
      expect(got.sort(), path).toEqual([...methods].sort());
    }
  });

  it("requires the bearer API key on every operation, with a Problem 401", () => {
    for (const [path, item] of Object.entries(paths)) {
      for (const [verb, op] of opsOf(item)) {
        const at = `${verb.toUpperCase()} ${path}`;
        expect(op.security, at).toEqual([{ bearerAuth: [] }]);
        const res401 = op.responses?.["401"];
        expect(res401, at).toBeDefined();
        expect(res401?.content?.["application/problem+json"]?.schema, at).toMatchObject({
          $ref: "#/components/schemas/Problem",
        });
      }
    }
  });

  it("registers the bearer securityScheme for csk_ keys", () => {
    expect(doc.components?.securitySchemes?.bearerAuth).toMatchObject({
      type: "http",
      scheme: "bearer",
    });
  });

  it("exposes the Document/Recipient/Field/Template/Webhook/Problem components", () => {
    const schemas = doc.components?.schemas ?? {};
    for (const name of ["Document", "Recipient", "Field", "Template", "Webhook", "Problem"]) {
      expect(schemas[name], name).toBeDefined();
    }
  });

  it("advertises Idempotency-Key on every create/send call that honors it", () => {
    for (const [path, verb] of IDEMPOTENCY_KEY_OPS) {
      const op = paths[path][verb];
      const header = (op.parameters ?? []).find(
        (p) => p.in === "header" && p.name === "Idempotency-Key",
      );
      expect(header, `${verb.toUpperCase()} ${path}`).toBeDefined();
    }
  });

  it("describes the direct-link mint as naturally idempotent, not keyed", () => {
    const op = paths["/templates/{id}/direct-link"].post;
    expect(op.description).toMatch(/naturally idempotent/i);
    const header = (op.parameters ?? []).find((p) => p.name === "Idempotency-Key");
    expect(header).toBeUndefined();
  });

  it("documents /me and what an agent's key reaches (0033)", () => {
    const me = paths["/me"].get.responses?.["200"]?.content?.["application/json"]?.schema as {
      properties?: Record<string, unknown>;
    };
    expect(Object.keys(me.properties ?? {}).sort()).toEqual(["email", "id", "kind", "name", "role"]);
    for (const [path, verb] of [
      ["/templates", "get"],
      ["/templates/{id}", "get"],
      ["/templates/{id}/documents", "post"],
    ] as const) {
      expect(paths[path][verb].description, `${verb.toUpperCase()} ${path}`).toMatch(/agent's key/);
    }
    expect(doc.components?.securitySchemes?.bearerAuth).toMatchObject({
      description: expect.stringMatching(/switched off/),
    });
  });

  it("documents the webhook create's deliberate Idempotency-Key skip, not keyed", () => {
    const op = paths["/webhooks"].post;
    expect(op.description).toMatch(/Idempotency-Key is not honored here/);
    expect(op.description).toMatch(/retry mints a new webhook/);
    const header = (op.parameters ?? []).find((p) => p.name === "Idempotency-Key");
    expect(header).toBeUndefined();
  });

  /**
   * The document other products build against without Corsac's code: Library's fake Corsac and its
   * spec-parity test (products/library/lib/integrations/corsac) read this file. Re-record it with
   * `UPDATE_OPENAPI=1 npx vitest run lib/api/openapi.test.ts` when the API changes, so the change is
   * visible in review and their tests run against it (library-verify.yml watches the file).
   */
  it("is the committed lib/api/openapi.json, generated for a placeholder origin", () => {
    const file = new URL("./openapi.json", import.meta.url);
    const generated = `${JSON.stringify(buildOpenApiDocument("https://corsac.example"), null, 2)}\n`;
    if (process.env.UPDATE_OPENAPI === "1") writeFileSync(file, generated);
    expect(readFileSync(file, "utf8")).toBe(generated);
  });
});
