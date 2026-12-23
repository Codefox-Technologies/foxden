import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { describe, expect, it } from "vitest";
import type { DbOrTx } from "@/db/client";
import { ownerSql } from "./owner";

describe("whether anybody has put a record in", () => {
  it("is no on an empty instance, and yes from the first lead, company, contact or opportunity", async () => {
    const { anyRecord } = await import("@/modules/records/first");
    const tables = ["leads", "companies", "contacts", "deals"];
    // The runtime role may make no temporary table.
    const owner = ownerSql();
    await drizzle(owner).transaction(async (tx) => {
      // Empty tables of the same names in front of the real ones, for this transaction alone: other files' rows
      // stay.
      for (const table of tables) await tx.execute(sql.raw(`create temp table ${table} (id text) on commit drop`));
      expect(await anyRecord(tx as unknown as DbOrTx)).toBe(false);
      for (const table of tables) {
        await tx.execute(sql.raw(`insert into ${table} values ('one')`));
        expect(await anyRecord(tx as unknown as DbOrTx), table).toBe(true);
        await tx.execute(sql.raw(`delete from ${table}`));
      }
    }).finally(() => owner.end());
  });
});
