/**
 * The merge rule: name, description and unit fill blanks only, so a re-import cannot rewrite a catalogue
 * curated by hand. The price overwrites, because re-importing a price list is how a price rise arrives.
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

export type { ProductCsvField };

/**
 * Order matters and narrowest wins: "Product code" has to reach `sku` before the broad `name` test, and
 * "Unit price" has to reach `price` before `unit`.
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

interface ProductCsvInput {
  name: string;
  sku?: string;
  description?: string;
  unit?: string;
  price?: string;
}

/**
 * Must match `productInputSchema`: nothing re-parses a row on the way in, so an over-long name would break
 * the product's own edit form.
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

function rowToProductInput(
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
    // A price list exported from an ERP often has the code but no name column.
    name: name || sku,
    sku: sku || undefined,
    description: get("description") || undefined,
    unit: get("unit") || undefined,
    price: normalizeImportedAmount(get("price")) || undefined,
  };
}

/** By code first, then by exact name. */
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
  // A row with a code is identified by that code only: falling back to the name would update the wrong
  // product and never create the new one.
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
      // The commit refuses a price it cannot read, so the preview has to say so.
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

/** A mapped price column with no list chosen is refused, not imported without the prices. */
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

  // A row at a time, so at the 10 000-row cap this is a long transaction. If that hurts, batch the lookups
  // by code rather than loosening the cap.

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
      // Fill blanks only: a re-import must not overwrite a description somebody wrote by hand.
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
        // Two rows in one file with the same code: the first wins and the second is reported, rather than taking
        // the whole import down.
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
        // A price that cannot be read is a bad cell, not a bad import. The product is already in; the row is
        // counted as skipped.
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
