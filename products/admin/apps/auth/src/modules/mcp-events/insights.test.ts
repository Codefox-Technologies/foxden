import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/db/client", () => ({ db: {} }));

const { appCondition } = await import("./insights");

const render = (app: Parameters<typeof appCondition>[0]) => new PgDialect().sqlToQuery(appCondition(app));

/**
 * The Assistant calls filter by app. The gateway records each call as Admin's under `<prefix>_<tool>`, and the page
 * shows those rows under the product (`callApp`), so "app = Fennec" has to find them too (soft-launch test).
 */
describe("appCondition", () => {
  it("a product's filter takes its own rows and the gateway's rows of its tools", () => {
    const { sql, params } = render("fennec");
    expect(sql).toBe('("mcp_call_events"."app" = $1 or ("mcp_call_events"."app" = $2 and "mcp_call_events"."tool" like $3))');
    expect(params).toEqual(["fennec", "management", "fennec\\_%"]);
  });

  it("names the product by its gateway prefix, not its app id", () => {
    expect(render("recall").params).toEqual(["recall", "management", "arctic\\_%"]);
  });

  it("Admin's filter keeps every Admin row; Culpeo's takes its culpeo_ rows", () => {
    expect(render("management")).toMatchObject({ sql: '"mcp_call_events"."app" = $1', params: ["management"] });
    expect(render("communications")).toMatchObject({ params: ["communications", "management", "culpeo\\_%"] });
  });
});
