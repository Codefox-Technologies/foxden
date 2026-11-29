import { describe, expect, it } from "vitest";
import { buildOpenApiDocument, describedRoutes } from "@/lib/api/openapi";
import { openApiPath, routesOnDisk } from "./helpers/routes";

/**
 * The generated description and the filesystem agree, exactly.
 *
 * `api-docs.test.ts` polices the same property for the hand-written guide and
 * allows an entry to live in another document. This one allows nothing: a
 * route with no operation here fails, and an operation whose route is gone
 * fails. There is no allowlist on purpose — the inventory is the whole value
 * of a generated contract, and an exception list is how it starts rotting.
 *
 * What this cannot check is whether a described *input* is right; that comes
 * for free, because the operations import the very schemas the handlers parse
 * with. What it also cannot check is response *fields*, which the document
 * does not claim to describe — see the docstring in `lib/api/openapi.ts`.
 */

const BASE = "https://agent.example.com";

describe("the generated description and the routes agree", () => {
  const disk = [...routesOnDisk().keys()].map(openApiPath).sort();
  const described = describedRoutes();

  it("every route on disk has an operation", () => {
    expect(described.filter((r) => !disk.includes(r))).toEqual([]);
    expect(disk.filter((r) => !described.includes(r))).toEqual([]);
  });

  it("describes every route exactly once", () => {
    expect(new Set(described).size).toBe(described.length);
  });
});

describe("the document itself", () => {
  const doc = buildOpenApiDocument(BASE) as unknown as {
    openapi: string;
    servers: Array<{ url: string }>;
    paths: Record<string, Record<string, unknown>>;
    components: { securitySchemes: Record<string, unknown>; schemas: Record<string, unknown> };
  };

  it("is OpenAPI 3.1 served from the install's own origin", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.servers).toEqual([{ url: BASE }]);
  });

  it("has an operation for every path and method on disk", () => {
    const inDoc: string[] = [];
    for (const [path, methods] of Object.entries(doc.paths)) {
      for (const method of Object.keys(methods)) inDoc.push(`${method.toUpperCase()} ${path}`);
    }
    expect(inDoc.sort()).toEqual([...routesOnDisk().keys()].map(openApiPath).sort());
  });

  it("declares every carrier a route actually accepts", () => {
    // The product has exactly these credentials; a seventh means auth changed
    // and this document has not caught up.
    expect(Object.keys(doc.components.securitySchemes).sort()).toEqual([
      "adminSignature",
      "metaSignature",
      "slackSignature",
      "staffSession",
      "suiteToken",
      "visitorBearer",
      "visitorSession",
    ]);
  });

  it("gives the suite token to /api/mcp and to nothing else", () => {
    const withReadKey: string[] = [];
    for (const [path, methods] of Object.entries(doc.paths)) {
      for (const [method, op] of Object.entries(methods)) {
        const security = (op as { security?: Array<Record<string, unknown>> }).security ?? [];
        if (security.some((s) => "suiteToken" in s)) withReadKey.push(`${method.toUpperCase()} ${path}`);
      }
    }
    expect(withReadKey.sort()).toEqual(["GET /api/mcp", "POST /api/mcp"]);
  });

  it("generates request bodies from the handlers' own schemas", () => {
    // `staffCreateInputSchema` is `.strict()`, so the wire refuses an unknown
    // field — the document has to say so or it is describing a kinder API than
    // the one that ships.
    const body = doc.paths["/api/staff"].post as {
      requestBody: { content: Record<string, { schema: Record<string, unknown> }> };
    };
    const schema = body.requestBody.content["application/json"].schema;
    expect(schema.type).toBe("object");
    expect(schema.additionalProperties).toBe(false);
    expect(Object.keys(schema.properties as object).sort()).toEqual(
      ["email", "name", "password", "role"].sort(),
    );
  });

  it("carries the one error envelope on every operation", () => {
    for (const [path, methods] of Object.entries(doc.paths)) {
      for (const [method, op] of Object.entries(methods)) {
        const responses = (op as { responses: Record<string, unknown> }).responses;
        expect(responses.default, `${method.toUpperCase()} ${path} has no default response`).toBeTruthy();
      }
    }
    expect(doc.components.schemas.Error).toBeTruthy();
  });
});
