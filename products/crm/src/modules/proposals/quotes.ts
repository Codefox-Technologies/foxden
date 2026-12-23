import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { businessDateString } from "@/common/business-days";
import { newId } from "@/common/ids";
import { parseAmountToCentimes } from "@/common/money";
import { features } from "@/config/env";
import { getSettings } from "@/modules/settings/registry";
import type { DbOrTx } from "@/db/client";
import { dealPapers, deals, pipelineMilestones, priceListItems, priceLists, products, proposalLines, proposals, QUOTE_KIND } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { dealSteps } from "@/modules/milestones/pipeline-steps";
import { record } from "@/modules/milestones/service";
import { paperSteps } from "@/modules/milestones/steps";
import { expandBundle } from "@/modules/products/bundles";
import { type QuoteLineAmounts, lineTotalCentimes, quoteTotals } from "./totals";
import type { QuoteInput, QuoteLineInput, QuoteLineUpdate, QuoteUpdate } from "./validation";

export interface QuoteLineRow {
  id: string;
  productId: string | null;
  description: string;
  unit: string | null;
  quantity: string;
  unitPriceCentimes: string;
  discountPct: string;
  /** null is the quote's rate. */
  taxPct: string | null;
  position: number;
  lineTotalCentimes: string;
}

/** A `proposals` row with a `quoteNo` and lines. A row without is a document somebody uploaded. */
export interface QuoteRow {
  id: string;
  dealId: string;
  quoteNo: number | null;
  /** As it was when the quote was made. */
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
  /** Highest rate first, rates with no tax left out. */
  taxes: Array<{ pct: string; taxCentimes: string }>;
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

/** Spelled out, because the derived type loses the nullability of the left join and the columns. */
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
    // A row with no lines is an uploaded document, and its value is the one somebody typed: computing it from
    // lines would blank it.
    const totals =
      amounts.length === 0 && head.valueCentimes !== null
        ? {
            subtotalCentimes: head.valueCentimes,
            discountCentimes: 0n,
            totalCentimes: head.valueCentimes,
            // An uploaded document's figure may already include tax, and nothing here knows, so it is never taxed.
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
      // An older quote may have no date: it reads as of the day it was made.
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
 * Oldest first, every status. Two queries, not one join: a quote with eight lines would come back eight
 * times.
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
 * A deliberate refusal: `actionError` passes it to the form as written, while a driver error is hidden
 * behind a fallback.
 */
export class QuoteError extends Error {}

/**
 * A quote is core and the catalogue optional: with `catalogue` off a quote is still built from free-typed
 * lines. The guard is here because `/deals/<id>` is a core route, so no proxy or route guard sees these
 * calls, and `save_quote` and `save_quote_line` are core tools absent from `MODULE_TOOLS`. The error needs
 * its snake_case `code`: a form shows the message, but the MCP layer scrubs it and passes on only the
 * code.
 */
const CATALOGUE_OFF = "The product catalogue is switched off on this instance.";

function catalogueOff(): QuoteError {
  return Object.assign(new QuoteError(CATALOGUE_OFF), { code: "catalogue_off" });
}

/**
 * The MCP tools hand over a bare string, and a negative discount is a price rise while over 100 pays the
 * customer.
 */
function checkPercent(value: string | undefined, what: string): void {
  if (value === undefined) return;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value.trim())) {
    throw new QuoteError(`${what} is a percentage, like 12.5.`);
  }
  if (Number(value) > 100) throw new QuoteError(`${what} cannot be more than 100%.`);
}

/** `numeric(12,3)` must hold it without rounding to nothing. */
function checkQuantity(value: string | undefined): void {
  if (value === undefined) return;
  if (!/^\d{1,9}(\.\d{1,3})?$/.test(value.trim()) || !(Number(value) > 0)) {
    throw new QuoteError("A line needs a quantity greater than zero.");
  }
}

/** The total lives on `proposals.value_centimes`, which the deal header, the exports and the reports read. */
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
 * The number is per deal. The deal row is locked first, or two quotes started at once would read the same
 * maximum; `proposals_deal_quote_no_key` catches what still slips through.
 */
export async function createQuote(
  tx: DbOrTx,
  input: QuoteInput & { dealId: string },
  /** Null when no person asked for it: the quote shell a stage rule opens. */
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
    // Every price on the list is in its currency, so the deal's currency would relabel them silently.
    currency = list.currency;
  }

  checkPercent(input.discountPct, "The overall discount");
  checkPercent(input.taxPct, "The tax rate");
  // Stamped once and never read live: a quote records what the customer was offered, so a later rate must
  // not rewrite it.
  const settings = await getSettings(tx);
  const taxPct = input.taxPct ?? settings.quoteTaxPct;

  // Per opportunity or across the instance (`quote_numbering`). Across it, one lock, so two quotes made at
  // once never share a number; per opportunity the deal's unique index refuses that.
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
    // The day it is made unless somebody picks another, so the page never prints a dash.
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
  if (input.status?.trim() === "sent") await quoteWentOut(tx, { id, dealId: input.dealId }, "manual");
  return { quoteId: id, quoteNo: next };
}

/**
 * Refuses a row with no `quote_no`: that is an uploaded document, and a quote write would recompute its
 * typed value from lines it does not have and overwrite it with zero.
 */
/** What the customer has been given to sign is what they sign: its lines and terms stand until it comes back, and for good once signed. */
async function requireUnsigned(tx: DbOrTx, quoteId: string) {
  const quote = await requireQuote(tx, quoteId);
  const [paper] = await tx
    .select({ status: dealPapers.status })
    .from(dealPapers)
    .where(and(eq(dealPapers.proposalId, quoteId), inArray(dealPapers.status, ["preparing", "sent", "completed"]), ne(dealPapers.kind, QUOTE_KIND)))
    .limit(1);
  if (paper?.status === "completed") throw new QuoteError("The customer signed this quote, so it cannot change. Start a new quote instead.");
  if (paper) throw new QuoteError("This quote is out to be signed, so it cannot change. Void it in Signatures first, or start a new quote.");
  return quote;
}

async function requireQuote(tx: DbOrTx, quoteId: string) {
  const [head] = await tx.select().from(proposals).where(eq(proposals.id, quoteId)).limit(1);
  if (!head) throw new QuoteError("Quote not found.");
  if (head.quoteNo === null) {
    throw new QuoteError("That is an uploaded document, not a quote built here.");
  }
  return head;
}

/**
 * With a `productId` the description, unit and price are copied from the catalogue as it stands now, so a
 * later price rise never reaches back into the quote.
 */
export async function addQuoteLine(
  tx: DbOrTx,
  input: QuoteLineInput & { quoteId: string },
  actorUserId: string,
): Promise<{ lineId: string }> {
  if (input.productId && !features.module("catalogue")) throw catalogueOff();

  const head = await requireUnsigned(tx, input.quoteId);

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
    // Left join: a product this list has no price for must still come back, so the refusal below can name it.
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
    // Blank or absent: the quote's rate.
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
 * A member the list has no price for is added at zero and left visible rather than skipped: a rep can see
 * a zero and fix it.
 */
export async function addBundleToQuote(
  tx: DbOrTx,
  input: { quoteId: string; bundleId: string },
  actorUserId: string,
): Promise<{ added: number; unpriced: number }> {
  // Unconditional: a bundle is a catalogue object.
  if (!features.module("catalogue")) throw catalogueOff();

  const head = await requireUnsigned(tx, input.quoteId);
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
  const head = await requireUnsigned(tx, before.proposalId);
  await writeAudit(tx, {
    actorUserId,
    action: "quote.line_updated",
    entityType: "deal",
    entityId: head.dealId,
    before: { lineId, description: before.description, quantity: before.quantity },
    after: { lineId, ...patch },
  });
}

/** Idempotent. */
export async function removeQuoteLine(
  tx: DbOrTx,
  lineId: string,
  actorUserId: string,
): Promise<{ removed: boolean }> {
  const [before] = await tx.select().from(proposalLines).where(eq(proposalLines.id, lineId)).limit(1);
  if (!before) return { removed: false };

  await tx.delete(proposalLines).where(eq(proposalLines.id, lineId));
  await recomputeTotal(tx, before.proposalId);
  const head = await requireUnsigned(tx, before.proposalId);
  await writeAudit(tx, {
    actorUserId,
    action: "quote.line_removed",
    entityType: "deal",
    entityId: head.dealId,
    before: { lineId, description: before.description },
  });
  return { removed: true };
}

export async function updateQuote(
  tx: DbOrTx,
  quoteId: string,
  patch: QuoteUpdate,
  actorUserId: string,
): Promise<void> {
  // The status is ours to set; everything else is on the page they sign.
  const { status: _status, ...printed } = patch;
  const before = await (Object.values(printed).some((v) => v !== undefined) ? requireUnsigned : requireQuote)(tx, quoteId);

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
  // An empty patch is reachable over MCP, and drizzle throws "No values to set" on one.
  if (Object.keys(set).length === 0) throw new QuoteError("Nothing to change on that quote.");

  await tx.update(proposals).set(set).where(eq(proposals.id, quoteId));

  if (patch.discountPct !== undefined) await recomputeTotal(tx, quoteId);
  // Marked sent by hand: the customer got it another way.
  if (set.status === "sent" && before.status !== "sent") await quoteWentOut(tx, before, "manual");

  await writeAudit(tx, {
    actorUserId,
    action: "quote.updated",
    entityType: "deal",
    entityId: before.dealId,
    before: { quoteId, status: before.status, discountPct: before.discountPct },
    after: { quoteId, ...patch },
  });
}

/**
 * Also proves the opportunity's "Quote sent" step, on a pipeline that lists one (`paperSteps`). A quote
 * sent again proves nothing new.
 */
export async function quoteWentOut(tx: DbOrTx, quote: { id: string; dealId: string }, proof: "email" | "manual"): Promise<void> {
  // An answer that came while the mail was on its way stands.
  await tx
    .update(proposals)
    .set({ status: "sent" })
    .where(and(eq(proposals.id, quote.id), sql`lower(trim(coalesce(${proposals.status}, ''))) NOT IN ('accepted', 'rejected')`));
  const step = paperSteps("quote").sent;
  if (!(await dealSteps(tx, quote.dealId)).some((s) => s.key === step)) return;
  const [proved] = await tx
    .select({ id: pipelineMilestones.id })
    .from(pipelineMilestones)
    .where(and(eq(pipelineMilestones.step, step), eq(pipelineMilestones.proofRef, quote.id), eq(pipelineMilestones.dealId, quote.dealId)))
    .limit(1);
  if (!proved) {
    await record(tx, { step, proof, proofRef: quote.id, dealId: quote.dealId, happenedAt: new Date() });
  }
}

/**
 * The customer signed the quote: it is accepted. Called where a paper is told to have ended (`paperEnded`), so once,
 * by whichever of Corsac's webhook and the nightly check hears of it first.
 */
export async function acceptSignedQuote(tx: DbOrTx, paperId: string): Promise<void> {
  const [paper] = await tx.select({ quoteId: dealPapers.proposalId, dealId: dealPapers.dealId }).from(dealPapers).where(eq(dealPapers.id, paperId)).limit(1);
  const quote = paper?.quoteId ? await getQuote(tx, paper.quoteId) : null;
  if (!paper || !quote || quote.status === "accepted") return;
  await tx.update(proposals).set({ status: "accepted" }).where(eq(proposals.id, quote.id));
  await writeAudit(tx, {
    action: "quote.signed", entityType: "deal", entityId: paper.dealId,
    before: { quoteId: quote.id, status: quote.status }, after: { quoteId: quote.id, status: "accepted" },
  });
}
