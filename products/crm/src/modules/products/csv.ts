/**
 * CSV import for the product catalogue — the plan's "an admin can import a
 * product list from a spreadsheet".
 *
 * Mirrors the companies importer (parse → map columns → preview → commit) and
 * reuses the RFC-4180 `parseCsv` and row cap from the capture module rather
 * than growing a second parser. What differs is the merge rule, and the
 * difference is deliberate:
 *
 *   - descriptive columns (name, description, unit) **fill blanks only**, the
 *     same rule companies use, so a re-import cannot quietly rewrite the
 *     catalogue somebody has been curating by hand;
 *   - the price column **overwrites**, because re-importing a price list is
 *     exactly how a price rise arrives, and a fill-blanks-only price would
 *     make the second import a no-op.
 *
 * A spreadsheet here means a CSV. Nothing in this app reads .xlsx, and adding
 * a parser for it is a bigger decision than this import needs.
 */

import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { priceLists, products } from "@/db/schema";
import { normalizeImportedAmount } from "@/common/money";
import { CsvImportError, MAX_IMPORT_ROWS, parseCsv } from "@/modules/capture/csv";
import { importColumns } from "@/modules/capture/record-csv";
import { cap } from "@/modules/integrations/lusha/capture-util";
import { ProductError, createProduct, setPrice, updateProduct } from "./service";

import { PRODUCT_CSV_FIELD_LABELS, type ProductCsvField } from "./csv-fields";

export { PRODUCT_CSV_FIELD_LABELS, type ProductCsvField };

/**
 * Guess a column mapping from header names (en + fr).
 *
 * Order matters and narrowest wins: a column headed "Product code" has to land
 * on `sku` before the broad `name` test can claim it, and "Unit price" has to
 * reach `price` before `unit` sees it.
 */
export function guessProductMapping(headers: string[]): ProductCsvField[] {
  return headers.map((raw) => {
    const h = raw.trim().toLowerCase();
    if (/(sku|item ?(no|code)|product ?(no|code)|^code$|^ref|référence|reference|part ?(no|number))/.test(h))
      return "sku";
    if (/(price|prix|amount|cost|tarif|rate)/.test(h)) return "price";
    if (/(unit|uom|packing|conditionnement)/.test(h)) return "unit";
    if (/(desc|détail|detail|spec|comment|note)/.test(h)) return "description";
    if (/(name|product|item|désignation|designation|libell|article)/.test(h)) return "name";
    return "skip";
  });
}

export interface ProductCsvInput {
  name: string;
  sku?: string;
  description?: string;
  unit?: string;
  price?: string;
}

/**
 * Per-column caps mirroring `productInputSchema` — nothing re-parses a row on
 * the way in, so an over-long name lands in the column and then bricks the
 * product's own edit form, which does parse. Truncating keeps the row rather
 * than dropping a real product.
 */
/** What `parseAmountToCentimes` will accept once the cell is normalized. */
const AMOUNT = /^-?\d+(\.\d{1,2})?$/;

const FIELD_MAX: Record<Exclude<ProductCsvField, "skip">, number> = {
  sku: 60,
  name: 200,
  description: 2000,
  unit: 40,
  price: 30,
};

export function rowToProductInput(
  row: string[],
  mapping: ProductCsvField[],
): ProductCsvInput | { error: string } {
  const get = (field: Exclude<ProductCsvField, "skip">): string => {
    const idx = mapping.indexOf(field);
    return idx >= 0 ? (cap(row[idx], FIELD_MAX[field]) ?? "") : "";
  };
  const name = get("name");
  const sku = get("sku");
  if (!name && !sku) return { error: "Missing name and code" };
  return {
    // A price list exported from an ERP often carries the code but not a
    // separate name column; the code is a usable label until someone edits it.
    name: name || sku,
    sku: sku || undefined,
    description: get("description") || undefined,
    unit: get("unit") || undefined,
    price: normalizeImportedAmount(get("price")) || undefined,
  };
}

/** Find the product a row means: by code first, then by exact name. */
async function findExisting(
  db: DbOrTx,
  input: ProductCsvInput,
): Promise<{ id: string; name: string; description: string | null; unit: string | null } | null> {
  const columns = {
    id: products.id,
    name: products.name,
    description: products.description,
    unit: products.unit,
  };
  // A row that carries a code is identified BY that code, full stop. Falling
  // back to the name would let "EP-9000 / Centrifuge" land on the existing
  // "EP-5810R / Centrifuge" and update the wrong product — and then the new one
  // never gets created at all. Only a row with no code is matched by name.
  if (input.sku) {
    const [bySku] = await db
      .select(columns)
      .from(products)
      .where(sql`lower(${products.sku}) = ${input.sku.trim().toLowerCase()}`)
      .limit(1);
    return bySku ?? null;
  }
  const [byName] = await db
    .select(columns)
    .from(products)
    .where(sql`lower(${products.name}) = ${input.name.trim().toLowerCase()}`)
    .limit(1);
  return byName ?? null;
}

export interface ProductRowPreview {
  index: number;
  input: ProductCsvInput;
  problem: string | null;
  willUpdate: { id: string; name: string } | null;
}

/** Which rows create a product and which land on one that already exists. */
export async function previewProductImport(
  db: DbOrTx,
  rows: string[][],
  mapping: ProductCsvField[],
): Promise<ProductRowPreview[]> {
  const previews: ProductRowPreview[] = [];
  for (let i = 0; i < rows.length; i++) {
    const parsed = rowToProductInput(rows[i] ?? [], mapping);
    if ("error" in parsed) {
      previews.push({
        index: i,
        input: { name: (rows[i] ?? []).join(" ").slice(0, 60) },
        problem: parsed.error,
        willUpdate: null,
      });
      continue;
    }
    const existing = await findExisting(db, parsed);
    previews.push({
      index: i,
      input: parsed,
      // The commit refuses a price it cannot read, and a row refused there is
      // silently absent from a preview that said it was fine. Say it here.
      problem: parsed.price !== undefined && !AMOUNT.test(parsed.price)
        ? `"${parsed.price}" is not an amount`
        : null,
      willUpdate: existing ? { id: existing.id, name: existing.name } : null,
    });
  }
  return previews;
}

export interface ProductImportResult {
  created: number;
  updated: number;
  priced: number;
  skipped: number;
}

/**
 * Apply the import. `priceListId` is where any mapped price column lands.
 *
 * Mapping a price column with no list chosen is refused outright rather than
 * imported without the prices: an admin who mapped the column meant the prices
 * to arrive, and a silent half-import is the worst of the three outcomes.
 */
async function commitProductImport(
  tx: DbOrTx,
  rows: string[][],
  mapping: ProductCsvField[],
  opts: { priceListId?: string },
  actorUserId: string,
): Promise<ProductImportResult> {
  if (rows.length > MAX_IMPORT_ROWS) {
    throw new ProductError(`Too many rows (max ${MAX_IMPORT_ROWS}).`);
  }
  const hasPriceColumn = mapping.includes("price");
  if (hasPriceColumn && !opts.priceListId) {
    throw new ProductError("Choose the price list these prices belong to.");
  }
  if (opts.priceListId) {
    const [list] = await tx
      .select({ id: priceLists.id })
      .from(priceLists)
      .where(eq(priceLists.id, opts.priceListId))
      .limit(1);
    if (!list) throw new ProductError("Price list not found.");
  }

  const result: ProductImportResult = { created: 0, updated: 0, priced: 0, skipped: 0 };

  // ponytail: a row at a time, like every other importer here — two lookups
  // and up to two writes each. At the 10 000-row cap that is a long
  // transaction; if a real catalogue makes it too long, the fix is to batch
  // the lookups by code, not to loosen the cap.

  for (const row of rows) {
    const parsed = rowToProductInput(row, mapping);
    if ("error" in parsed) {
      result.skipped++;
      continue;
    }

    const existing = await findExisting(tx, parsed);
    let productId: string;

    if (existing) {
      productId = existing.id;
      // Fill blanks only — a re-import must not overwrite a description
      // somebody wrote by hand.
      const patch: { description?: string; unit?: string } = {};
      if (parsed.description && !existing.description) patch.description = parsed.description;
      if (parsed.unit && !existing.unit) patch.unit = parsed.unit;
      if (Object.keys(patch).length > 0) {
        await updateProduct(tx, productId, patch, actorUserId);
      }
      result.updated++;
    } else {
      try {
        ({ productId } = await createProduct(tx, parsed, actorUserId));
        result.created++;
      } catch (err) {
        // Two rows in one file claiming the same code: the first wins and the
        // second is reported rather than taking the whole import down.
        if (err instanceof ProductError) {
          result.skipped++;
          continue;
        }
        throw err;
      }
    }

    if (parsed.price && opts.priceListId) {
      try {
        await setPrice(
          tx,
          { priceListId: opts.priceListId, productId, unitPrice: parsed.price },
          actorUserId,
        );
        result.priced++;
      } catch (err) {
        // An unparseable price is a bad cell, not a bad import. The product is
        // already in; the row is counted as skipped so the report is honest.
        if (err instanceof ProductError) {
          result.skipped++;
          continue;
        }
        throw err;
      }
    }
  }

  return result;
}

/**
 * A CSV's text imported as Settings → Catalogue's import does (and
 * `import_products` over MCP, FNC-529): its headings mapped the same way, or
 * as `mapping` says, any price onto `priceListId`.
 */
export async function importProductsCsv(
  tx: DbOrTx,
  text: string,
  actorUserId: string,
  opts: { mapping?: Readonly<Record<string, string>> | readonly string[]; priceListId?: string } = {},
): Promise<ProductImportResult> {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new CsvImportError("The CSV needs a header row and at least one data row.");
  const headers = rows[0]!;
  const allowed = Object.keys(PRODUCT_CSV_FIELD_LABELS) as ProductCsvField[];
  const columns = importColumns(headers, guessProductMapping(headers), opts.mapping, allowed, []) as ProductCsvField[];
  return commitProductImport(tx, rows.slice(1), columns, { priceListId: opts.priceListId }, actorUserId);
}
