import { eq, sql as dsql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Quotes — the plan's third pre-cut item.
 *
 * "A quote belongs to a deal. A deal can have many quotes over time, and the
 *  history stays. A quote has line items from the catalogue or typed free, a
 *  currency, a per-line and overall discount, a status."
 *
 * The behaviour worth proving is the copying. A line is a record of what a
 * customer was offered, so the catalogue moving underneath it — a price rise,
 * a withdrawn product, a deleted one — must not change what the quote says.
 */
describe("quotes", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let cat: typeof import("@/modules/products/service");
  let bundlesSvc: typeof import("@/modules/products/bundles");
  let svc: typeof import("@/modules/proposals/quotes");

  let userId: string;
  let dealId: string;
  let zarList: string;
  let analyser: string;
  let installDay: string;
  const stamp = newId("x").slice(-6);

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    cat = await import("@/modules/products/service");
    bundlesSvc = await import("@/modules/products/bundles");
    svc = await import("@/modules/proposals/quotes");

    userId = newId("usr");
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@test.local`,
      name: "Quote Rep",
      role: "admin",
    });

    const companyId = newId("cmp");
    await db
      .insert(schema.companies)
      .values({ id: companyId, name: `Acme ${stamp}`, normalizedName: `acme ${stamp}` });
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({
      id: contactId,
      companyId,
      firstName: "Matthew",
      lastName: stamp,
      email: `${contactId}@test.local`,
    });

    const [pipeline] = await db.select().from(schema.pipelines).limit(1);
    const [stage] = await db
      .select()
      .from(schema.pipelineStages)
      .where(eq(schema.pipelineStages.pipelineId, pipeline!.id))
      .limit(1);

    dealId = newId("dl");
    await db.insert(schema.deals).values({
      id: dealId,
      pipelineId: pipeline!.id,
      stageId: stage!.id,
      contactId,
      companyId,
      ownerId: userId,
      title: `Lab rollout ${stamp}`,
      currency: "USD",
    });

    ({ priceListId: zarList } = await db.transaction((tx) =>
      cat.createPriceList(tx, { name: `AED list ${stamp}`, currency: "AED" }, userId),
    ));
    ({ productId: analyser } = await db.transaction((tx) =>
      cat.createProduct(tx, { name: `Analyser ${stamp}`, unit: "each" }, userId),
    ));
    ({ productId: installDay } = await db.transaction((tx) =>
      cat.createProduct(tx, { name: `Install ${stamp}`, unit: "day" }, userId),
    ));
    await db.transaction((tx) =>
      cat.setPrice(tx, { priceListId: zarList, productId: analyser, unitPrice: "128500.00" }, userId),
    );
    await db.transaction((tx) =>
      cat.setPrice(tx, { priceListId: zarList, productId: installDay, unitPrice: "4500.00" }, userId),
    );
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("takes the price list's currency, not the deal's", async () => {
    const { quoteId, quoteNo } = await db.transaction((tx) =>
      svc.createQuote(tx, { dealId, priceListId: zarList }, userId),
    );
    expect(quoteNo).toBe(1);

    const quote = await svc.getQuote(db, quoteId);
    // The deal is in USD; every price on the chosen list is in AED, so quoting
    // them under USD would relabel them silently.
    expect(quote?.currency).toBe("AED");
    expect(quote?.status).toBe("draft");
    expect(quote?.name).toBe("Quote 1");
  });

  it("numbers quotes per deal, so the page can show quote one and quote two", async () => {
    const second = await db.transaction((tx) => svc.createQuote(tx, { dealId }, userId));
    expect(second.quoteNo).toBe(2);

    const all = await svc.listQuotesForDeal(db, dealId);
    expect(all.map((q) => q.quoteNo)).toEqual([1, 2]);
    // The history stays: nothing filters the older one out.
    expect(all).toHaveLength(2);
  });

  // DEAL-04 (B7): across the instance, the next number is the instance's, with its prefix.
  it("numbers across the instance, with a prefix, where the team says so", async () => {
    const { setSetting } = await import("@/modules/settings/registry");
    const rollback = new Error("rollback");
    await db
      .transaction(async (tx) => {
        await setSetting(tx, "quote_numbering", "across_all:Q-", userId);
        const [row] = (await tx.execute(dsql`SELECT coalesce(max(quote_no), 0)::int AS top FROM proposals`)) as unknown as Array<{ top: number }>;
        const top = row!.top;
        const made = await svc.createQuote(tx, { dealId }, userId);
        expect(made.quoteNo).toBe(top + 1);
        expect((await svc.getQuote(tx, made.quoteId))?.name).toBe(`Quote Q-${top + 1}`);
        // A new prefix numbers the next quote only: the one made above keeps its Q- (polish).
        await setSetting(tx, "quote_numbering", "across_all:P-", userId);
        const later = await svc.createQuote(tx, { dealId }, userId);
        expect((await svc.getQuote(tx, made.quoteId))?.quotePrefix).toBe("Q-");
        expect((await svc.getQuote(tx, later.quoteId))?.quotePrefix).toBe("P-");
        throw rollback;
      })
      .catch((err) => {
        if (err !== rollback) throw err;
      });
  });

  it("copies description, unit and price off the catalogue when a line names a product", async () => {
    const { quoteId } = await db.transaction((tx) =>
      svc.createQuote(tx, { dealId, priceListId: zarList }, userId),
    );
    await db.transaction((tx) =>
      svc.addQuoteLine(tx, { quoteId, productId: analyser, quantity: "2" }, userId),
    );

    const quote = await svc.getQuote(db, quoteId);
    expect(quote?.lines[0]).toMatchObject({
      productId: analyser,
      unit: "each",
      unitPriceCentimes: "12850000",
      quantity: "2.000",
      lineTotalCentimes: "25700000",
    });
    expect(quote?.lines[0]?.description).toContain("Analyser");
    expect(quote?.totalCentimes).toBe("25700000");
  });

  /** The whole reason a line copies rather than references. */
  it("does not reprice a quote when the catalogue price changes underneath it", async () => {
    const { quoteId } = await db.transaction((tx) =>
      svc.createQuote(tx, { dealId, priceListId: zarList }, userId),
    );
    await db.transaction((tx) => svc.addQuoteLine(tx, { quoteId, productId: analyser }, userId));
    const before = await svc.getQuote(db, quoteId);

    await db.transaction((tx) =>
      cat.setPrice(tx, { priceListId: zarList, productId: analyser, unitPrice: "199000.00" }, userId),
    );

    const after = await svc.getQuote(db, quoteId);
    expect(after?.lines[0]?.unitPriceCentimes).toBe(before?.lines[0]?.unitPriceCentimes);
    expect(after?.totalCentimes).toBe("12850000");
  });

  /** Deleting the product must not blank the line the customer was sent. */
  it("keeps a line's description and price when its product is deleted", async () => {
    const doomed = await db.transaction((tx) =>
      cat.createProduct(tx, { name: `Doomed ${stamp}` }, userId),
    );
    await db.transaction((tx) =>
      cat.setPrice(tx, { priceListId: zarList, productId: doomed.productId, unitPrice: "77.00" }, userId),
    );
    const { quoteId } = await db.transaction((tx) =>
      svc.createQuote(tx, { dealId, priceListId: zarList }, userId),
    );
    await db.transaction((tx) =>
      svc.addQuoteLine(tx, { quoteId, productId: doomed.productId }, userId),
    );

    await db.transaction((tx) => cat.deleteProduct(tx, doomed.productId, userId));

    const quote = await svc.getQuote(db, quoteId);
    expect(quote?.lines).toHaveLength(1);
    expect(quote?.lines[0]?.productId).toBeNull();
    expect(quote?.lines[0]?.description).toContain("Doomed");
    expect(quote?.lines[0]?.unitPriceCentimes).toBe("7700");
  });

  it("takes a line typed free, with no product at all", async () => {
    const { quoteId } = await db.transaction((tx) => svc.createQuote(tx, { dealId }, userId));
    await db.transaction((tx) =>
      svc.addQuoteLine(
        tx,
        { quoteId, description: "Site survey", unitPrice: "1200.00", quantity: "1" },
        userId,
      ),
    );

    const quote = await svc.getQuote(db, quoteId);
    expect(quote?.lines[0]).toMatchObject({
      productId: null,
      description: "Site survey",
      unitPriceCentimes: "120000",
    });
  });

  // DEAL-13 (Day 8): a line's own rate is stored, taxed with the lines at that rate, and "" puts it back on the quote's.
  it("taxes a line at its own rate, and back at the quote's when it is cleared", async () => {
    const { quoteId } = await db.transaction((tx) => svc.createQuote(tx, { dealId, taxPct: "20" }, userId));
    await db.transaction((tx) => svc.addQuoteLine(tx, { quoteId, description: "Service", unitPrice: "100.00" }, userId));
    const { lineId } = await db.transaction((tx) => svc.addQuoteLine(tx, { quoteId, description: "Book", unitPrice: "30.00", taxPct: "5" }, userId));

    let quote = await svc.getQuote(db, quoteId);
    expect(quote?.lines.map((l) => l.taxPct)).toEqual([null, "5.00"]);
    expect(quote?.taxes).toEqual([{ pct: "20.00", taxCentimes: "2000" }, { pct: "5.00", taxCentimes: "150" }]);
    expect(quote?.grandTotalCentimes).toBe("15150");
    await expect(db.transaction((tx) => svc.updateQuoteLine(tx, lineId, { taxPct: "120" }, userId))).rejects.toThrow(/more than 100/);

    await db.transaction((tx) => svc.updateQuoteLine(tx, lineId, { taxPct: "" }, userId));
    quote = await svc.getQuote(db, quoteId);
    expect(quote?.lines[1]?.taxPct).toBeNull();
    expect(quote?.taxes).toEqual([{ pct: "20.00", taxCentimes: "2600" }]);
    // The net is still what the deal is worth: tax never reaches value_centimes.
    expect(quote?.totalCentimes).toBe("13000");
  });

  it("compounds the per-line discount and the overall one", async () => {
    const { quoteId } = await db.transaction((tx) =>
      svc.createQuote(tx, { dealId, priceListId: zarList }, userId),
    );
    // 100.00 less 10% = 90.00
    await db.transaction((tx) =>
      svc.addQuoteLine(
        tx,
        { quoteId, description: "Widget", unitPrice: "100.00", discountPct: "10" },
        userId,
      ),
    );
    await db.transaction((tx) => svc.updateQuote(tx, quoteId, { discountPct: "10" }, userId));

    const quote = await svc.getQuote(db, quoteId);
    expect(quote?.subtotalCentimes).toBe("9000");
    // 90.00 less another 10% = 81.00 — not 80.00.
    expect(quote?.totalCentimes).toBe("8100");
    expect(quote?.discountCentimes).toBe("900");
  });

  /**
   * The header total lives on `proposals.value_centimes`, which the deal page,
   * the exports and the reports already read. If a line change did not write
   * it, the page would show one number and the quote another.
   */
  it("writes the total back onto the row the deal page reads", async () => {
    const { quoteId } = await db.transaction((tx) =>
      svc.createQuote(tx, { dealId, priceListId: zarList }, userId),
    );
    const { lineId } = await db.transaction((tx) =>
      svc.addQuoteLine(tx, { quoteId, productId: installDay, quantity: "3" }, userId),
    );

    const stored = async () => {
      const [row] = await db
        .select({ v: schema.proposals.valueCentimes })
        .from(schema.proposals)
        .where(eq(schema.proposals.id, quoteId));
      return row?.v?.toString() ?? null;
    };
    expect(await stored()).toBe("1350000");

    await db.transaction((tx) => svc.updateQuoteLine(tx, lineId, { quantity: "1" }, userId));
    expect(await stored()).toBe("450000");

    await db.transaction((tx) => svc.removeQuoteLine(tx, lineId, userId));
    expect(await stored()).toBe("0");

    // Deletes are idempotent — a second one reports nothing to do.
    expect((await db.transaction((tx) => svc.removeQuoteLine(tx, lineId, userId))).removed).toBe(false);
  });

  it("drops a bundle in as lines, and says how many had no price", async () => {
    const unpricedOne = await db.transaction((tx) =>
      cat.createProduct(tx, { name: `Zeta unpriced ${stamp}` }, userId),
    );
    const bundle = await db.transaction((tx) =>
      bundlesSvc.createBundle(tx, { name: `Pack ${stamp}` }, userId),
    );
    await db.transaction((tx) =>
      bundlesSvc.setBundleItem(
        tx,
        { bundleId: bundle.bundleId, productId: installDay, quantity: "2", position: 0 },
        userId,
      ),
    );
    await db.transaction((tx) =>
      bundlesSvc.setBundleItem(
        tx,
        { bundleId: bundle.bundleId, productId: unpricedOne.productId, quantity: "1", position: 1 },
        userId,
      ),
    );

    const { quoteId } = await db.transaction((tx) =>
      svc.createQuote(tx, { dealId, priceListId: zarList }, userId),
    );
    const added = await db.transaction((tx) =>
      svc.addBundleToQuote(tx, { quoteId, bundleId: bundle.bundleId }, userId),
    );
    expect(added).toEqual({ added: 2, unpriced: 1 });

    const quote = await svc.getQuote(db, quoteId);
    // The unpriced member is there at zero, visible, rather than missing.
    expect(quote?.lines).toHaveLength(2);
    expect(quote?.lines[1]?.unitPriceCentimes).toBe("0");
    expect(quote?.totalCentimes).toBe("900000");
  });

  it("refuses a bundle on a quote with no price list", async () => {
    const bundle = await db.transaction((tx) =>
      bundlesSvc.createBundle(tx, { name: `Loose ${stamp}` }, userId),
    );
    const { quoteId } = await db.transaction((tx) => svc.createQuote(tx, { dealId }, userId));
    await expect(
      db.transaction((tx) => svc.addBundleToQuote(tx, { quoteId, bundleId: bundle.bundleId }, userId)),
    ).rejects.toThrow(/price list/i);
  });

  it("refuses a catalogue line the quote's list has no price for", async () => {
    const unpricedTwo = await db.transaction((tx) =>
      cat.createProduct(tx, { name: `Nopricelist ${stamp}` }, userId),
    );
    const { quoteId } = await db.transaction((tx) =>
      svc.createQuote(tx, { dealId, priceListId: zarList }, userId),
    );
    await expect(
      db.transaction((tx) =>
        svc.addQuoteLine(tx, { quoteId, productId: unpricedTwo.productId }, userId),
      ),
    ).rejects.toThrow(/no price on this quote/i);

    // …but typing a price on the line is accepted.
    const ok = await db.transaction((tx) =>
      svc.addQuoteLine(
        tx,
        { quoteId, productId: unpricedTwo.productId, unitPrice: "42.00" },
        userId,
      ),
    );
    expect(ok.lineId).toBeTruthy();
  });

  it("refuses a nonsense quantity, price or discount", async () => {
    const { quoteId } = await db.transaction((tx) => svc.createQuote(tx, { dealId }, userId));
    await expect(
      db.transaction((tx) =>
        svc.addQuoteLine(tx, { quoteId, description: "x", unitPrice: "banana" }, userId),
      ),
    ).rejects.toThrow(/is not an amount/i);
    await expect(
      db.transaction((tx) =>
        svc.addQuoteLine(tx, { quoteId, description: "x", unitPrice: "-1" }, userId),
      ),
    ).rejects.toThrow(/cannot be negative/i);
    await expect(
      db.transaction((tx) =>
        svc.addQuoteLine(tx, { quoteId, description: "x", unitPrice: "1", quantity: "0" }, userId),
      ),
    ).rejects.toThrow(/greater than zero/i);
    await expect(
      db.transaction((tx) => svc.addQuoteLine(tx, { quoteId, unitPrice: "1" }, userId)),
    ).rejects.toThrow(/needs a description/i);
  });
  /**
   * `proposals` now holds two kinds of row, and the older kind was here first.
   * An uploaded document has a value somebody typed and no lines to recompute
   * it from — so the deal page must keep showing that figure, and a quote write
   * must not touch the row at all.
   */
  it("keeps an uploaded document's recorded value, and refuses to quote-edit it", async () => {
    const uploadedId = newId("prop");
    await db.insert(schema.proposals).values({
      id: uploadedId,
      dealId,
      name: `Signed proposal ${stamp}`,
      status: "accepted",
      valueCentimes: 4_500_000n,
      currency: "USD",
      proposalDate: "2026-08-01",
    });

    const all = await svc.listQuotesForDeal(db, dealId);
    const uploaded = all.find((q) => q.id === uploadedId);
    expect(uploaded?.quoteNo).toBeNull();
    expect(uploaded?.totalCentimes).toBe("4500000");
    expect(uploaded?.lines).toHaveLength(0);

    for (const attempt of [
      () => db.transaction((tx) => svc.updateQuote(tx, uploadedId, { discountPct: "5" }, userId)),
      () =>
        db.transaction((tx) =>
          svc.addQuoteLine(tx, { quoteId: uploadedId, description: "x", unitPrice: "1" }, userId),
        ),
    ]) {
      await expect(attempt()).rejects.toThrow(/uploaded document/i);
    }

    // …and the value it was carrying is still there afterwards.
    const after = await svc.getQuote(db, uploadedId);
    expect(after?.totalCentimes).toBe("4500000");
  });

  /**
   * The rate is a record of what the customer was offered, like every line's
   * price. Reading it live would mean the day the rate changes, every quote
   * already printed and sent quietly says something else.
   */
  it("stamps the tax rate when the quote is made, and never moves it again", async () => {
    const reg = await import("@/modules/settings/registry");
    await db.transaction((tx) => reg.setSetting(tx, "quote_tax_pct", "15", userId));
    const { quoteId } = await db.transaction((tx) =>
      svc.createQuote(tx, { dealId, priceListId: zarList }, userId),
    );
    await db.transaction((tx) =>
      svc.addQuoteLine(tx, { quoteId, productId: analyser, quantity: "1" }, userId),
    );

    const quoted = await svc.getQuote(db, quoteId);
    expect(quoted?.taxPct).toBe("15.00");
    // 100 000.00 net, 15% of it, and the two add up to what is charged.
    expect(quoted?.taxCentimes).toBe(
      ((BigInt(quoted!.totalCentimes) * 1500n + 5000n) / 10_000n).toString(),
    );
    expect(BigInt(quoted!.grandTotalCentimes)).toBe(
      BigInt(quoted!.totalCentimes) + BigInt(quoted!.taxCentimes),
    );

    // The rate changes for next year's quotes. This one was already sent.
    await db.transaction((tx) => reg.setSetting(tx, "quote_tax_pct", "20", userId));
    expect((await svc.getQuote(db, quoteId))?.taxPct).toBe("15.00");
    const { quoteId: later } = await db.transaction((tx) =>
      svc.createQuote(tx, { dealId, priceListId: zarList }, userId),
    );
    expect((await svc.getQuote(db, later))?.taxPct).toBe("20.00");

    await db.transaction((tx) => reg.setSetting(tx, "quote_tax_pct", "0", userId));
  });

  it("leaves what the deal is worth net of tax, so nothing downstream double-counts", async () => {
    const reg = await import("@/modules/settings/registry");
    await db.transaction((tx) => reg.setSetting(tx, "quote_tax_pct", "15", userId));
    const { quoteId } = await db.transaction((tx) =>
      svc.createQuote(tx, { dealId, priceListId: zarList }, userId),
    );
    await db.transaction((tx) =>
      svc.addQuoteLine(tx, { quoteId, productId: analyser, quantity: "1" }, userId),
    );
    const quote = await svc.getQuote(db, quoteId);
    const [row] = await db
      .select({ value: schema.proposals.valueCentimes })
      .from(schema.proposals)
      .where(eq(schema.proposals.id, quoteId));
    expect(row?.value?.toString()).toBe(quote?.totalCentimes);
    expect(row?.value?.toString()).not.toBe(quote?.grandTotalCentimes);
    await db.transaction((tx) => reg.setSetting(tx, "quote_tax_pct", "0", userId));
  });

  it("refuses a percentage a numeric(5,2) column could not hold", async () => {
    const { quoteId } = await db.transaction((tx) =>
      svc.createQuote(tx, { dealId, priceListId: zarList }, userId),
    );
    for (const bad of ["-5", "150", "abc", "1.234"]) {
      await expect(
        db.transaction((tx) => svc.updateQuote(tx, quoteId, { discountPct: bad }, userId)),
      ).rejects.toThrow(/percentage|more than 100/i);
    }
    await expect(
      db.transaction((tx) =>
        svc.addQuoteLine(tx, { quoteId, description: "x", unitPrice: "1", discountPct: "-1" }, userId),
      ),
    ).rejects.toThrow(/percentage/i);
  });
});
