import { drizzle } from "drizzle-orm/postgres-js";
import { describe, expect, it } from "vitest";
import { versions } from "@/lib/db/schema";
import { changedBy, writtenBy } from "./queries";

describe("writtenBy: what counts as a person's own writing (Home's first steps)", () => {
  it("asks for them among a version's authors, on the channels that are writing only", () => {
    const { sql, params } = drizzle.mock().select({ id: versions.id }).from(versions).where(writtenBy("usr_1")).toSQL();
    expect(sql).toMatch(/= ANY\("versions"\."author_ids"\)/);
    expect(sql).toMatch(/"versions"\."channel" in/);
    expect(params).toEqual(["usr_1", "editor", "mcp", "proposal", "restore"]);
    // An import (what a fresh organisation starts with, a mirror, a folder an import made) is not among them.
    expect(params).not.toContain("import");
    expect(params).not.toContain("sync");
  });
});

describe("changedBy: who Home's week and /changes name for a page's newest version", () => {
  it("names its author here", () => {
    expect(changedBy("Ada Lovelace", null)).toBe("Ada Lovelace");
  });

  it("names an imported author nobody here has as imported, never as someone gone", () => {
    expect(changedBy(null, "Vulpes Library")).toBe("Vulpes Library (imported)");
  });

  it("names nobody when the version names nobody", () => {
    expect(changedBy(null, null)).toBeNull();
  });
});
