import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { businessDateString } from "@/common/business-days";
import { newId } from "@/common/ids";
import { parseAmountToCentimes } from "@/common/money";
import { features } from "@/config/env";
import { getSettings } from "@/modules/settings/registry";
import type { DbOrTx } from "@/db/client";
import { deals, priceListItems, priceLists, products, proposalLines, proposals } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { expandBundle } from "@/modules/products/bundles";
import { type QuoteLineAmounts, lineTotalCentimes, quoteTotals } from "./totals";
import type { QuoteInput, QuoteLineInput, QuoteLineUpdate, QuoteUpdate } from "./validation";

/** One line as the deal page and the quote document render it. */
export interface QuoteLineRow {
  id: string;
  productId: string | null;
  description: string;
  unit: string | null;
  quantity: string;
  unitPriceCentimes: string;
  discountPct: string;
  /** This line's own tax rate; null is the quote's (DEAL-13). */
  taxPct: string | null;
  position: number;
  /** What this line comes to after its own discount. */
  lineTotalCentimes: string;
}

/**
 * A quote: a `proposals` row with lines.
 *
 * A row with no lines is a document somebody uploaded — the deal page has
 * always had those and still shows them. `quoteNo` is what tells them apart on
 * screen, and what the customer quotes back at you on the phone.
 */
export interface QuoteRow {
  id: string;
  dealId: string;
  quoteNo: number | null;
  /** Printed before the number, as it was when the quote was made. */
  quotePrefix: string;
  name: string;
  quoteDate: string | null;
  status: string | null;
  currency: string;
  notes: string | null;
  priceListId: string | null;
  priceListName: string | null;
  discountPct: string;
  /** The rate this quote was offered at; "0" for an untaxed one. */
  taxPct: string;
  subtotalCentimes: string;
  discountCentimes: string;
  /** Net of discount, before tax. */
  totalCentimes: string;
  taxCentimes: string;
  /** The tax at each rate the lines carry, highest first, rates with no tax left out (DEAL-13). */
  taxes: Array<{ pct: string; taxCentimes: string }>;
  /** What the customer pays. */
  grandTotalCentimes: string;
  hasFile: boolean;
  fileName: string | null;
  createdAt: Date;
  lines: QuoteLineRow[];
}

const HEAD_COLUMNS = {
  id: proposals.id,
  dealId: proposals.dealId,
  quoteNo: proposals.quoteNo,
  quotePrefix: proposals.quotePrefix,
  name: proposals.name,
  quoteDate: proposals.proposalDate,
  status: proposals.status,
  currency: proposals.currency,
  notes: proposals.notes,
  priceListId: proposals.priceListId,
  priceListName: priceLists.name,
  discountPct: proposals.discountPct,
  taxPct: proposals.taxPct,
  valueCentimes: proposals.valueCentimes,
  fileName: proposals.fileName,
  storedName: proposals.storedName,
  createdAt: proposals.createdAt,
};

/** What `HEAD_COLUMNS` selects. Spelled out rather than derived, because the
 *  derived form loses the nullability the left join and the columns carry. */
interface Head {
  id: string;
  dealId: string;
  quoteNo: number | null;
  quotePrefix: string;
  name: string;
  quoteDate: string | null;
  status: string | null;
  currency: string;
  notes: string | null;
  priceListId: string | null;
  priceListName: string | null;
  discountPct: string;
  taxPct: string;
  valueCentimes: bigint | null;
  fileName: string | null;
  storedName: string | null;
  createdAt: Date;
}

/** Fold the head rows and their lines into the shape the UI reads. */
function assemble(heads: Head[], lines: (typeof proposalLines.$inferSelect)[]): QuoteRow[] {
  const byProposal = new Map<string, QuoteLineRow[]>();
  const amountsByProposal = new Map<string, QuoteLineAmounts[]>();
  for (const line of lines) {
    const amounts: QuoteLineAmounts = {
      quantity: line.quantity,
      unitPriceCentimes: line.unitPriceCentimes,
      discountPct: line.discountPct,
      taxPct: line.taxPct,
    };
    const rows = byProposal.get(line.proposalId) ?? [];
    rows.push({
      id: line.id,
      productId: line.productId,
      description: line.description,
      unit: line.unit,
      quantity: line.quantity,
      unitPriceCentimes: line.unitPriceCentimes.toString(),
      discountPct: line.discountPct,
      taxPct: line.taxPct,
      position: line.position,
      lineTotalCentimes: lineTotalCentimes(amounts).toString(),
    });
    byProposal.set(line.proposalId, rows);
    const list = amountsByProposal.get(line.proposalId) ?? [];
    list.push(amounts);
    amountsByProposal.set(line.proposalId, list);
  }

  return heads.map((head) => {
    const amounts = amountsByProposal.get(head.id) ?? [];
    // A row with no lines is a document somebody uploaded, and the value it
    // carries is the one they typed. Computing zero from the lines it does not
    // have would blank a figure that has been on the deal page for months.
    const totals =
      amounts.length === 0 && head.valueCentimes !== null
        ? {
            subtotalCentimes: head.valueCentimes,
            discountCentimes: 0n,
            totalCentimes: head.valueCentimes,
            // An uploaded document's figure is the one a person typed, and
            // nothing here knows whether tax is already in it. Taxing it would
            // grow every legacy proposal on the deal page by a fictional 15%.
            taxCentimes: 0n,
            taxes: [],
            grandTotalCentimes: head.valueCentimes,
          }
        : quoteTotals(amounts, head.discountPct, head.taxPct);
    return {
      id: head.id,
      dealId: head.dealId,
      quoteNo: head.quoteNo,
      quotePrefix: head.quotePrefix,
      name: head.name,
      // A quote made before quotes were dated on creation reads as of the day it was made.
      quoteDate: head.quoteDate ?? (head.quoteNo !== null ? businessDateString(head.createdAt) : null),
      status: head.status,
      currency: head.currency,
      notes: head.notes,
      priceListId: head.priceListId,
      priceListName: head.priceListName,
      discountPct: head.discountPct,
      taxPct: head.taxPct,
      subtotalCentimes: totals.subtotalCentimes.toString(),
      discountCentimes: totals.discountCentimes.toString(),
      totalCentimes: totals.totalCentimes.toString(),
      taxCentimes: totals.taxCentimes.toString(),
      taxes: totals.taxes.map((t) => ({ pct: t.pct, taxCentimes: t.taxCentimes.toString() })),
      grandTotalCentimes: totals.grandTotalCentimes.toString(),
      hasFile: head.storedName !== null,
      fileName: head.fileName,
      createdAt: head.createdAt,
      lines: byProposal.get(head.id) ?? [],
    };
  });
}

/**
 * Every quote and uploaded document on a deal, oldest first — the history
 * stays, which is the plan's word for it, so nothing here filters by status.
 *
 * Two queries rather than one join: a quote with eight lines would come back
 * eight times and the fold would have to undo it.
 */
export async function listQuotesForDeal(db: DbOrTx, dealId: string): Promise<QuoteRow[]> {
  const heads = await db
    .select(HEAD_COLUMNS)
    .from(proposals)
    .leftJoin(priceLists, eq(priceLists.id, proposals.priceListId))
    .where(eq(proposals.dealId, dealId))
    .orderBy(asc(proposals.createdAt));

  if (heads.length === 0) return [];

  const lines = await db
    .select()
    .from(proposalLines)
    .where(
      inArray(
        proposalLines.proposalId,
        heads.map((h) => h.id),
      ),
    )
    .orderBy(asc(proposalLines.position), asc(proposalLines.createdAt));

  return assemble(heads, lines);
}

/** One quote, for the document page and the MCP read tool. */
export async function getQuote(db: DbOrTx, quoteId: string): Promise<QuoteRow | null> {
  const [head] = await db
    .select(HEAD_COLUMNS)
    .from(proposals)
    .leftJoin(priceLists, eq(priceLists.id, proposals.priceListId))
    .where(eq(proposals.id, quoteId))
    .limit(1);
  if (!head) return null;

  const lines = await db
    .select()
    .from(proposalLines)
    .where(eq(proposalLines.proposalId, quoteId))
    .orderBy(asc(proposalLines.position), asc(proposalLines.createdAt));

  return assemble([head], lines)[0] ?? null;
}

/**
 * A deliberate refusal, as opposed to a bug. `actionError` passes these through
 * to the form verbatim while it swallows driver errors behind a fallback.
 *
 * The MCP client sees only "Tool <name> failed" — the tool wrapper scrubs every
 * thrown message on purpose — so the sentence here is written for the browser.
 */
export class QuoteError extends Error {}

/**
 * A quote is CORE — a named, dated, valued document on a deal, which is what
 * `proposals` already was. The catalogue is optional. So the refusal is not
 * "you cannot quote", it is "you cannot reach the catalogue from here": with
 * `catalogue` switched off a quote is still built, from free-typed lines.
 *
 * The guard sits in the service rather than in the three server actions
 * because `/deals/<id>` is a core route — neither `proxy.ts` nor a route
 * guard ever sees those actions — and because the MCP tools `create_quote`
 * and `add_quote_line` take the same two catalogue ids and are deliberately
 * absent from `MODULE_TOOLS`, being core tools. One guard here covers a stale
 * browser tab, an agent, and whatever calls these next.
 *
 * It carries a `code`, which the two callers read differently and both need. A
 * server action shows `err.message` verbatim, so a person gets the sentence. An
 * MCP handler does NOT: `toolErrorResult` scrubs the message — deliberately,
 * because a raw throw can carry SQL — and passes on only a snake_case `code`.
 * Without one the agent is told `Tool create_quote failed.` and has no way to
 * learn that the instance simply has no catalogue.
 */
const CATALOGUE_OFF = "The product catalogue is switched off on this instance.";

/** The refusal above, in the shape both callers can use. */
function catalogueOff(): QuoteError {
  return Object.assign(new QuoteError(CATALOGUE_OFF), { code: "catalogue_off" });
}

/**
 * A percentage that `numeric(5,2)` will hold and the maths will read.
 *
 * The zod schemas guard the browser forms, but an MCP client hands over a bare
 * string — and a negative discount is a price rise the rep never typed, while
 * anything over 100 is a quote that pays the customer.
 */
function checkPercent(value: string | undefined, what: string): void {
  if (value === undefined) return;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value.trim())) {
    throw new QuoteError(`${what} is a percentage, like 12.5.`);
  }
  if (Number(value) > 100) throw new QuoteError(`${what} cannot be more than 100%.`);
}

/** A quantity that `numeric(12,3)` will hold without silently rounding to nothing. */
function checkQuantity(value: string | undefined): void {
  if (value === undefined) return;
  if (!/^\d{1,9}(\.\d{1,3})?$/.test(value.trim()) || !(Number(value) > 0)) {
    throw new QuoteError("A line needs a quantity greater than zero.");
  }
}

/**
 * Recompute what a quote comes to and write it onto the head row.
 *
 * `proposals.value_centimes` predates lines and is what the deal header, the
 * exports and the reports already read, so the total lives there rather than in
 * a second place that could disagree with it.
 */
async function recomputeTotal(tx: DbOrTx, quoteId: string): Promise<bigint> {
  const head = await requireQuote(tx, quoteId);

  const lines = await tx
    .select({
      quantity: proposalLines.quantity,
      unitPriceCentimes: proposalLines.unitPriceCentimes,
      discountPct: proposalLines.discountPct,
    })
    .from(proposalLines)
    .where(eq(proposalLines.proposalId, quoteId));

  const { totalCentimes } = quoteTotals(lines, head.discountPct);
  await tx.update(proposals).set({ valueCentimes: totalCentimes }).where(eq(proposals.id, quoteId));
  return totalCentimes;
}

/**
 * Start a quote on a deal.
 *
 * The number is per deal and comes from the deal's own high-water mark. Two
 * reps starting a quote at the same moment would both read the same maximum,
 * so the deal row is locked first: quote creation on one opportunity is
 * serialised, and `proposals_deal_quote_no_key` is there for the case that
 * still slips through.
 */
export async function createQuote(
  tx: DbOrTx,
  input: QuoteInput & { dealId: string },
  /** Null when no person asked for it — the quote shell a stage rule opens (play 17). */
  actorUserId: string | null,
): Promise<{ quoteId: string; quoteNo: number }> {
  if (input.priceListId && !features.module("catalogue")) throw catalogueOff();

  const [deal] = await tx
    .select({ id: deals.id, currency: deals.currency })
    .from(deals)
    .where(eq(deals.id, input.dealId))
    .for("update")
    .limit(1);
  if (!deal) throw new QuoteError("Opportunity not found.");

  let currency = deal.currency;
  if (input.priceListId) {
    const [list] = await tx
      .select({ id: priceLists.id, currency: priceLists.currency })
      .from(priceLists)
      .where(eq(priceLists.id, input.priceListId))
      .limit(1);
    if (!list) throw new QuoteError("Price list not found.");
    // The list decides the currency: every price on it is in that currency, so
    // quoting them under the deal's currency would relabel them silently.
    currency = list.currency;
  }

  checkPercent(input.discountPct, "The overall discount");
  checkPercent(input.taxPct, "The tax rate");
  // Stamped once, here, from the instance's rate — never read live afterwards.
  // A quote is a record of what the customer was offered, so raising the rate
  // next year must not rewrite what was printed last year.
  const settings = await getSettings(tx);
  const taxPct = input.taxPct ?? settings.quoteTaxPct;

  // Per opportunity or across the instance (DEAL-04, `quote_numbering`). Across
  // it, one lock for the instance's numbers, so two quotes made at once never
  // share one (per opportunity, the deal's unique index already refuses that).
  const { scope, prefix } = settings.quoteNumbering;
  if (scope === "across_all") await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('quote_no'))`);
  const [{ next } = { next: 1 }] = await tx
    .select({ next: sql<number>`coalesce(max(${proposals.quoteNo}), 0)::int + 1` })
    .from(proposals)
    .where(scope === "per_opportunity" ? eq(proposals.dealId, input.dealId) : undefined);

  const id = newId("qte");
  await tx.insert(proposals).values({
    id,
    dealId: input.dealId,
    quoteNo: next,
    quotePrefix: prefix,
    name: input.name?.trim() || `Quote ${prefix}${next}`,
    // A quote is dated the day it is made unless somebody picks another day,
    // so the page and the PDF never print a dash where the date belongs.
    proposalDate: input.quoteDate ?? businessDateString(),
    status: input.status?.trim() || "draft",
    currency,
    notes: input.notes?.trim() || null,
    priceListId: input.priceListId ?? null,
    discountPct: input.discountPct ?? "0",
    taxPct,
    valueCentimes: 0n,
    createdBy: actorUserId,
  });

  await writeAudit(tx, {
    actorUserId,
    action: "quote.created",
    entityType: "deal",
    entityId: input.dealId,
    after: { quoteId: id, quoteNo: next, currency, priceListId: input.priceListId ?? null },
  });
  return { quoteId: id, quoteNo: next };
}

/**
 * Load a quote's head, refusing anything that is not one.
 *
 * `proposals` now holds two kinds of row. A row with no `quote_no` is a
 * document somebody uploaded, carrying a value they typed; running a quote
 * write over it would recompute that value from the lines it does not have and
 * overwrite it with zero. So the writes refuse it. The reads do not — the deal
 * page lists both.
 */
async function requireQuote(tx: DbOrTx, quoteId: string) {
  const [head] = await tx.select().from(proposals).where(eq(proposals.id, quoteId)).limit(1);
  if (!head) throw new QuoteError("Quote not found.");
  if (head.quoteNo === null) {
    throw new QuoteError("That is an uploaded document, not a quote built here.");
  }
  return head;
}

/**
 * Add a line — from the catalogue, or typed free.
 *
 * With a `productId` and a quote built from a price list, the description, unit
 * and price are copied from the catalogue as it stands right now. That copy is
 * the point: the line is a record of what the customer was offered, so a later
 * price rise must not reach back into it.
 */
export async function addQuoteLine(
  tx: DbOrTx,
  input: QuoteLineInput & { quoteId: string },
  actorUserId: string,
): Promise<{ lineId: string }> {
  if (input.productId && !features.module("catalogue")) throw catalogueOff();

  const head = await requireQuote(tx, input.quoteId);

  let description = input.description?.trim() ?? "";
  let unit: string | null = input.unit?.trim() || null;
  let unitPriceCentimes: bigint | null = null;

  if (input.unitPrice !== undefined && input.unitPrice !== "") {
    try {
      unitPriceCentimes = parseAmountToCentimes(input.unitPrice);
    } catch {
      throw new QuoteError(`"${input.unitPrice}" is not an amount.`);
    }
  }

  if (input.productId) {
    // Left join, not inner: a product that this quote's list has no price for
    // still has to come back, so the refusal below can name it.
    const [priced] = await tx
      .select({
        name: products.name,
        unit: products.unit,
        listPrice: priceListItems.unitPriceCentimes,
      })
      .from(products)
      .leftJoin(
        priceListItems,
        and(
          eq(priceListItems.productId, products.id),
          eq(priceListItems.priceListId, head.priceListId ?? ""),
        ),
      )
      .where(eq(products.id, input.productId))
      .limit(1);
    if (!priced) throw new QuoteError("Product not found.");

    if (!description) description = priced.name;
    if (!unit) unit = priced.unit;
    if (unitPriceCentimes === null) {
      if (priced.listPrice === null) {
        throw new QuoteError(
          `${priced.name} has no price on this quote's price list; type one on the line.`,
        );
      }
      unitPriceCentimes = priced.listPrice;
    }
  }

  if (!description) throw new QuoteError("A line needs a description.");
  if (unitPriceCentimes === null) throw new QuoteError("A line needs a price.");
  if (unitPriceCentimes < 0n) throw new QuoteError("A line price cannot be negative.");

  const quantity = input.quantity ?? "1";
  checkQuantity(quantity);
  checkPercent(input.discountPct, "A line discount");
  checkPercent(input.taxPct || undefined, "A line's tax rate");

  const lineId = newId("qln");
  await tx.insert(proposalLines).values({
    id: lineId,
    proposalId: input.quoteId,
    productId: input.productId ?? null,
    description,
    unit,
    quantity,
    unitPriceCentimes,
    discountPct: input.discountPct ?? "0",
    // Blank or absent: the quote's rate (DEAL-13).
    taxPct: input.taxPct || null,
    position: input.position ?? (await nextLinePosition(tx, input.quoteId)),
  });

  await recomputeTotal(tx, input.quoteId);
  await writeAudit(tx, {
    actorUserId,
    action: "quote.line_added",
    entityType: "deal",
    entityId: head.dealId,
    after: { quoteId: input.quoteId, lineId, description, quantity },
  });
  return { lineId };
}

async function nextLinePosition(tx: DbOrTx, quoteId: string): Promise<number> {
  const [{ next } = { next: 0 }] = await tx
    .select({ next: sql<number>`coalesce(max(${proposalLines.position}), -1)::int + 1` })
    .from(proposalLines)
    .where(eq(proposalLines.proposalId, quoteId));
  return next;
}

/**
 * Drop a bundle onto a quote, expanded into its lines.
 *
 * A member the quote's price list has no price for is added at zero and left
 * visible rather than skipped: a rep can see a zero and fix it, and cannot see
 * a line that was never added.
 */
export async function addBundleToQuote(
  tx: DbOrTx,
  input: { quoteId: string; bundleId: string },
  actorUserId: string,
): Promise<{ added: number; unpriced: number }> {
  // Unconditional, unlike the two above: a bundle is a catalogue object, so
  // there is no catalogue-free version of this call.
  if (!features.module("catalogue")) throw catalogueOff();

  const head = await requireQuote(tx, input.quoteId);
  if (!head.priceListId) {
    throw new QuoteError("Build this quote from a price list before adding a bundle to it.");
  }

  const expanded = await expandBundle(tx, input.bundleId, head.priceListId);
  let position = await nextLinePosition(tx, input.quoteId);
  let unpriced = 0;

  for (const line of expanded) {
    if (line.unitPriceCentimes === null) unpriced++;
    await tx.insert(proposalLines).values({
      id: newId("qln"),
      proposalId: input.quoteId,
      productId: line.productId,
      description: line.description,
      unit: line.unit,
      quantity: line.quantity,
      unitPriceCentimes: BigInt(line.unitPriceCentimes ?? "0"),
      position: position++,
    });
  }

  await recomputeTotal(tx, input.quoteId);
  await writeAudit(tx, {
    actorUserId,
    action: "quote.bundle_added",
    entityType: "deal",
    entityId: head.dealId,
    after: { quoteId: input.quoteId, bundleId: input.bundleId, lines: expanded.length, unpriced },
  });
  return { added: expanded.length, unpriced };
}

/** Change a line. Absent keys leave the column alone. */
export async function updateQuoteLine(
  tx: DbOrTx,
  lineId: string,
  patch: QuoteLineUpdate,
  actorUserId: string,
): Promise<void> {
  const [before] = await tx.select().from(proposalLines).where(eq(proposalLines.id, lineId)).limit(1);
  if (!before) throw new QuoteError("Line not found.");

  let unitPriceCentimes: bigint | undefined;
  if (patch.unitPrice !== undefined) {
    try {
      unitPriceCentimes = parseAmountToCentimes(patch.unitPrice);
    } catch {
      throw new QuoteError(`"${patch.unitPrice}" is not an amount.`);
    }
    if (unitPriceCentimes < 0n) throw new QuoteError("A line price cannot be negative.");
  }
  checkQuantity(patch.quantity);
  checkPercent(patch.discountPct, "A line discount");
  checkPercent(patch.taxPct || undefined, "A line's tax rate");
  if (patch.description !== undefined && !patch.description.trim()) {
    throw new QuoteError("A line needs a description.");
  }

  await tx
    .update(proposalLines)
    .set({
      ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
      ...(patch.unit !== undefined ? { unit: patch.unit.trim() || null } : {}),
      ...(patch.quantity !== undefined ? { quantity: patch.quantity } : {}),
      ...(unitPriceCentimes !== undefined ? { unitPriceCentimes } : {}),
      ...(patch.discountPct !== undefined ? { discountPct: patch.discountPct } : {}),
      // "" puts the line back on the quote's rate.
      ...(patch.taxPct !== undefined ? { taxPct: patch.taxPct.trim() || null } : {}),
      ...(patch.position !== undefined ? { position: patch.position } : {}),
      updatedAt: new Date(),
    })
    .where(eq(proposalLines.id, lineId));

  await recomputeTotal(tx, before.proposalId);
  const head = await requireQuote(tx, before.proposalId);
  await writeAudit(tx, {
    actorUserId,
    action: "quote.line_updated",
    entityType: "deal",
    entityId: head.dealId,
    before: { lineId, description: before.description, quantity: before.quantity },
    after: { lineId, ...patch },
  });
}

/** Take a line off a quote. Deletes are idempotent. */
export async function removeQuoteLine(
  tx: DbOrTx,
  lineId: string,
  actorUserId: string,
): Promise<{ removed: boolean }> {
  const [before] = await tx.select().from(proposalLines).where(eq(proposalLines.id, lineId)).limit(1);
  if (!before) return { removed: false };

  await tx.delete(proposalLines).where(eq(proposalLines.id, lineId));
  await recomputeTotal(tx, before.proposalId);
  const head = await requireQuote(tx, before.proposalId);
  await writeAudit(tx, {
    actorUserId,
    action: "quote.line_removed",
    entityType: "deal",
    entityId: head.dealId,
    before: { lineId, description: before.description },
  });
  return { removed: true };
}

/** Change a quote's own fields — its name, date, status or overall discount. */
export async function updateQuote(
  tx: DbOrTx,
  quoteId: string,
  patch: QuoteUpdate,
  actorUserId: string,
): Promise<void> {
  const before = await requireQuote(tx, quoteId);

  if (patch.name !== undefined && !patch.name.trim()) {
    throw new QuoteError("A quote needs a name.");
  }
  checkPercent(patch.discountPct, "The overall discount");
  checkPercent(patch.taxPct, "The tax rate");

  const set = {
    ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
    ...(patch.quoteDate !== undefined ? { proposalDate: patch.quoteDate || null } : {}),
    ...(patch.status !== undefined ? { status: patch.status.trim() || null } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes.trim() || null } : {}),
    ...(patch.discountPct !== undefined ? { discountPct: patch.discountPct } : {}),
    ...(patch.taxPct !== undefined ? { taxPct: patch.taxPct } : {}),
  };
  // `update_quote` with only a quoteId is a reachable no-op over MCP, and
  // drizzle throws "No values to set" on an empty patch rather than doing
  // nothing. Say so in a sentence instead.
  if (Object.keys(set).length === 0) throw new QuoteError("Nothing to change on that quote.");

  await tx.update(proposals).set(set).where(eq(proposals.id, quoteId));

  if (patch.discountPct !== undefined) await recomputeTotal(tx, quoteId);

  await writeAudit(tx, {
    actorUserId,
    action: "quote.updated",
    entityType: "deal",
    entityId: before.dealId,
    before: { quoteId, status: before.status, discountPct: before.discountPct },
    after: { quoteId, ...patch },
  });
}
