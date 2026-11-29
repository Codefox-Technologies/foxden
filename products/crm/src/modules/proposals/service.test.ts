import { describe, expect, it } from "vitest";
import type { DbOrTx } from "@/db/client";
import { deleteProposal } from "./service";

/**
 * The one rule that decides whether a `proposals` row can be taken back.
 *
 * It lives in `deleteProposal` rather than in the deal page's server action
 * because the MCP tool `delete_quote` removes rows through the same function,
 * and a rule written twice is a rule that will disagree with itself. These
 * exercise it without a database: the fake answers the one SELECT the function
 * makes and records whether the DELETE happened.
 */
function fakeTx(row: Record<string, unknown> | null) {
  const writes: string[] = [];
  const tx = {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => (row ? [row] : []) }) }),
    }),
    delete: () => ({
      where: async () => {
        writes.push("delete");
      },
    }),
    insert: () => ({
      values: async () => {
        writes.push("audit");
      },
    }),
  } as unknown as DbOrTx;
  return { tx, writes };
}

const quote = (status: string | null) => ({
  id: "prp_1",
  dealId: "dl_1",
  name: "Quote 2",
  quoteNo: 2,
  status,
  storedName: null,
});

describe("deleteProposal", () => {
  it("removes a built quote while it is still a draft", async () => {
    const { tx, writes } = fakeTx(quote("draft"));
    const removed = await deleteProposal(tx, "prp_1", "usr_1");
    expect(removed?.id).toBe("prp_1");
    expect(writes).toEqual(["delete", "audit"]);
  });

  it("refuses a built quote that has left draft, and names the way out", async () => {
    for (const status of ["sent", "accepted", "rejected"]) {
      const { tx, writes } = fakeTx(quote(status));
      await expect(deleteProposal(tx, "prp_1", "usr_1")).rejects.toThrow(/Mark it rejected/);
      // Nothing was written, so a refused delete cannot half-happen.
      expect(writes).toEqual([]);
    }
  });

  it("removes an uploaded document whatever its status — nothing else can", async () => {
    // No quote_no: a document somebody attached. It has no edit form and every
    // quote write refuses it, so removing it is the only correction there is.
    const { tx, writes } = fakeTx({ ...quote("sent"), quoteNo: null });
    const removed = await deleteProposal(tx, "prp_1", "usr_1");
    expect(removed?.id).toBe("prp_1");
    expect(writes).toEqual(["delete", "audit"]);
  });

  it("is idempotent — a row that is already gone is not an error", async () => {
    const { tx, writes } = fakeTx(null);
    expect(await deleteProposal(tx, "prp_gone", "usr_1")).toBeNull();
    expect(writes).toEqual([]);
  });
});
