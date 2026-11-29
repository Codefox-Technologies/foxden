import { afterEach, describe, expect, it } from "vitest";
import type { DbOrTx } from "@/db/client";
import { addBundleToQuote, addQuoteLine, createQuote } from "./quotes";

/**
 * A quote is CORE — it is a `proposals` row, and the build plan asked for
 * quotes to grow out of proposals rather than sit beside them. The catalogue
 * is optional. So `DISABLED_MODULES=catalogue` does not mean "no quotes", it
 * means "no managed products, price lists or bundles", and a quote is still
 * built from free-typed lines.
 *
 * The gap this covers: all three of these are reachable on `/deals/<id>`, a
 * core route that `proxy.ts` never matches and no layout guards, and the MCP
 * twins `create_quote` and `add_quote_line` are deliberately core tools taking
 * the same two catalogue ids. The fresh UI hides every catalogue control when
 * the module is off; a stale tab, a bookmarked POST and an agent do not.
 */
const explodes = new Proxy(
  {},
  {
    get() {
      throw new Error("the guard did not fire — this call reached the database");
    },
  },
) as DbOrTx;

const saved = process.env.DISABLED_MODULES;
afterEach(() => {
  if (saved === undefined) delete process.env.DISABLED_MODULES;
  else process.env.DISABLED_MODULES = saved;
});

const REFUSAL = /catalogue is switched off/;

describe("with the catalogue module off", () => {
  it("refuses a quote started from a price list", async () => {
    process.env.DISABLED_MODULES = "catalogue";
    await expect(
      createQuote(explodes, { dealId: "dl_1", priceListId: "prl_1" }, "usr_1"),
    ).rejects.toThrow(REFUSAL);
  });

  it("refuses a line that names a catalogue product", async () => {
    process.env.DISABLED_MODULES = "catalogue";
    await expect(
      addQuoteLine(explodes, { quoteId: "prp_1", productId: "prd_1", quantity: "1" }, "usr_1"),
    ).rejects.toThrow(REFUSAL);
  });

  /**
   * The refusal carries a code as well as a sentence, and it has to: a server
   * action shows `err.message` to a person, while `toolErrorResult` scrubs the
   * message and passes on only a snake_case `code`. Without one an agent is
   * told `Tool create_quote failed.` and nothing more.
   */
  it("carries a code, so the MCP scrubber has something left to relay", async () => {
    process.env.DISABLED_MODULES = "catalogue";
    await expect(
      createQuote(explodes, { dealId: "dl_1", priceListId: "prl_1" }, "usr_1"),
    ).rejects.toMatchObject({ code: "catalogue_off" });
  });

  it("refuses a bundle outright — there is no catalogue-free version of one", async () => {
    process.env.DISABLED_MODULES = "catalogue";
    await expect(
      addBundleToQuote(explodes, { quoteId: "prp_1", bundleId: "bnd_1" }, "usr_1"),
    ).rejects.toThrow(REFUSAL);
  });

  it("still lets a quote be started, and a line typed by hand", async () => {
    process.env.DISABLED_MODULES = "catalogue";
    // Past the guard and into the database, which is the whole point: these two
    // are core and must keep working.
    await expect(createQuote(explodes, { dealId: "dl_1" }, "usr_1")).rejects.toThrow(
      /reached the database/,
    );
    await expect(
      addQuoteLine(explodes, { quoteId: "prp_1", description: "Site survey", quantity: "1" }, "usr_1"),
    ).rejects.toThrow(/reached the database/);
  });

  it("control: with the catalogue on, all three get as far as the database", async () => {
    delete process.env.DISABLED_MODULES;
    for (const call of [
      () => createQuote(explodes, { dealId: "dl_1", priceListId: "prl_1" }, "usr_1"),
      () => addQuoteLine(explodes, { quoteId: "prp_1", productId: "prd_1", quantity: "1" }, "usr_1"),
      () => addBundleToQuote(explodes, { quoteId: "prp_1", bundleId: "bnd_1" }, "usr_1"),
    ]) {
      await expect(call()).rejects.toThrow(/reached the database/);
    }
  });
});
