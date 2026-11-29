import { and, asc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { newId } from "@/common/ids";
import { parseAmountToCentimes } from "@/common/money";
import type { DbOrTx } from "@/db/client";
import { priceListItems, priceLists, products } from "@/db/schema";
import { orderByColumn } from "@/lib/sort";
import { writeAudit } from "@/modules/activities/service";
import { resolveCurrency } from "@/modules/settings/registry";
import type {
  PriceListInput,
  PriceListUpdate,
  ProductInput,
  ProductUpdate,
} from "./validation";

/** What one product costs on one list. Money is a string at every boundary. */
interface ProductPriceRow {
  priceListId: string;
  priceListName: string;
  currency: string;
  unitPriceCentimes: string;
}

/** A catalogue entry with whatever prices have been set for it. */
interface ProductRow {
  id: string;
  sku: string | null;
  name: string;
  description: string | null;
  unit: string | null;
  active: boolean;
  prices: ProductPriceRow[];
}

/** A price list, with how many products are priced on it. */
interface PriceListRow {
  id: string;
  name: string;
  department: string | null;
  currency: string;
  isDefault: boolean;
  active: boolean;
  itemCount: number;
}

/** A priced line ready to drop onto a quote. */
interface PricedProductRow {
  productId: string;
  sku: string | null;
  name: string;
  unit: string | null;
  unitPriceCentimes: string;
}

interface ProductListFilters {
  query?: string;
  includeInactive?: boolean;
  limit?: number;
  offset?: number;
}

/** The catalogue filter, shared so `countProducts` cannot drift from the list
 *  it counts — a total that disagrees with the rows under it is worse than no
 *  total at all. */
function productListWhere(filters: ProductListFilters) {
  const q = filters.query?.trim();
  return and(
    filters.includeInactive ? undefined : eq(products.active, true),
    q
      ? or(ilike(products.name, `%${q}%`), ilike(products.sku, `%${q}%`), ilike(products.description, `%${q}%`))
      : undefined,
  );
}

/**
 * The catalogue, name order, each product carrying its price on every list.
 *
 * Two queries rather than one join: a product on three price lists would come
 * back three times and the fold would have to undo it. The parent set is small
 * and capped, so the second query is one `IN (...)`.
 */
export async function listProducts(
  db: DbOrTx,
  filters: ProductListFilters = {},
): Promise<ProductRow[]> {
  const where = productListWhere(filters);

  const rows = await db
    .select({
      id: products.id,
      sku: products.sku,
      name: products.name,
      description: products.description,
      unit: products.unit,
      active: products.active,
    })
    .from(products)
    .where(where)
    // Closed by `id`, not bare `name`. `products.name` is not unique — the only
    // unique index on this table is the partial one on `lower(sku)` — and an
    // OFFSET over a partial order is undefined: Postgres may return a tied block
    // in a different order per execution, which serves a row on two pages and on
    // neither. That did not matter while this was one capped list; it does the
    // moment it is paged. Same rule `lib/sort.ts` states for every other list in
    // the app.
    .orderBy(orderByColumn(products.name, "asc", products.id))
    .limit(filters.limit ?? 500)
    .offset(filters.offset ?? 0);

  if (rows.length === 0) return [];

  const priced = await db
    .select({
      productId: priceListItems.productId,
      priceListId: priceLists.id,
      priceListName: priceLists.name,
      currency: priceLists.currency,
      unitPriceCentimes: priceListItems.unitPriceCentimes,
    })
    .from(priceListItems)
    .innerJoin(priceLists, eq(priceLists.id, priceListItems.priceListId))
    .where(
      inArray(
        priceListItems.productId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(priceLists.name));

  const byProduct = new Map<string, ProductPriceRow[]>();
  for (const p of priced) {
    const list = byProduct.get(p.productId) ?? [];
    list.push({
      priceListId: p.priceListId,
      priceListName: p.priceListName,
      currency: p.currency,
      unitPriceCentimes: p.unitPriceCentimes.toString(),
    });
    byProduct.set(p.productId, list);
  }

  return rows.map((r) => ({ ...r, prices: byProduct.get(r.id) ?? [] }));
}

/**
 * How many products the same filters match.
 *
 * The catalogue screen printed the length of the array above as the size of the
 * catalogue, under a list capped at 500 — so an instance that had just imported
 * 2 134 rows was told it held 500 products and read that as a failed import.
 * This is a separate function rather than a `{ rows, total }` pair for the
 * reason `countCompanies` gives: the bare array is also the `list_products` MCP
 * payload and the bundle picker's input, and paging one screen should not
 * rewrite either.
 */
export async function countProducts(db: DbOrTx, filters: ProductListFilters = {}): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(products)
    .where(productListWhere(filters));
  return row?.n ?? 0;
}

/** Price lists, name order, with the number of products priced on each. */
export async function listPriceLists(
  db: DbOrTx,
  filters: { includeInactive?: boolean } = {},
): Promise<PriceListRow[]> {
  const rows = await db
    .select({
      id: priceLists.id,
      name: priceLists.name,
      department: priceLists.department,
      currency: priceLists.currency,
      isDefault: priceLists.isDefault,
      active: priceLists.active,
      itemCount: sql<number>`(
        SELECT count(*)::int FROM ${priceListItems}
        WHERE ${priceListItems.priceListId} = ${priceLists.id}
      )`,
    })
    .from(priceLists)
    .where(filters.includeInactive ? undefined : eq(priceLists.active, true))
    .orderBy(asc(priceLists.name));

  return rows;
}

/**
 * What one list prices, for the quote builder's product picker.
 *
 * Only products that are both active and actually priced on the list come back:
 * a rep picking from a list should not be offered a line with no price.
 */
export async function listPricedProducts(
  db: DbOrTx,
  priceListId: string,
  filters: { query?: string; limit?: number; offset?: number } = {},
): Promise<PricedProductRow[]> {
  const q = filters.query?.trim();
  const rows = await db
    .select({
      productId: products.id,
      sku: products.sku,
      name: products.name,
      unit: products.unit,
      unitPriceCentimes: priceListItems.unitPriceCentimes,
    })
    .from(priceListItems)
    .innerJoin(products, eq(products.id, priceListItems.productId))
    .where(
      and(
        eq(priceListItems.priceListId, priceListId),
        eq(products.active, true),
        q ? or(ilike(products.name, `%${q}%`), ilike(products.sku, `%${q}%`)) : undefined,
      ),
    )
    .orderBy(asc(products.name), asc(products.id))
    .limit(filters.limit ?? 500)
    .offset(filters.offset ?? 0);

  return rows.map((r) => ({ ...r, unitPriceCentimes: r.unitPriceCentimes.toString() }));
}

/**
 * A deliberate refusal, as opposed to a bug. `actionError` passes these through
 * to the form verbatim while it swallows driver errors behind a fallback.
 *
 * The MCP client sees only "Tool <name> failed" — the tool wrapper scrubs every
 * thrown message on purpose — so the sentence here is written for the browser.
 */
export class ProductError extends Error {}

/** Add a product to the catalogue. Attributed + audited. */
export async function createProduct(
  tx: DbOrTx,
  input: ProductInput,
  actorUserId: string,
): Promise<{ productId: string }> {
  // The zod schema guards the browser form; the MCP tool's inputSchema is
  // looser, so this is where a blank name is actually refused. One guard for
  // both callers, which is the point of it living in the service.
  const name = input.name.trim();
  if (!name) throw new ProductError("A product needs a name.");
  const sku = input.sku?.trim() || null;

  const id = newId("prd");
  const inserted = await tx
    .insert(products)
    .values({
      id,
      name,
      sku,
      description: input.description?.trim() || null,
      unit: input.unit?.trim() || null,
      active: input.active ?? true,
    })
    // The unique index is on lower(sku), so a clash here is a duplicate
    // catalogue code however it was typed.
    .onConflictDoNothing()
    .returning({ id: products.id });

  // Only a SKU can collide — the unique index is partial on `lower(sku)`, so a
  // product with no code cannot conflict with anything.
  if (inserted.length === 0) {
    throw new ProductError(`${sku ?? name} is already the code of another product.`);
  }

  await writeAudit(tx, {
    actorUserId,
    action: "product.created",
    entityType: "product",
    entityId: id,
    after: { name, sku },
  });
  return { productId: id };
}

/** Patch a product's own fields. Absent keys leave the column unchanged. */
export async function updateProduct(
  tx: DbOrTx,
  productId: string,
  patch: ProductUpdate,
  actorUserId: string,
): Promise<void> {
  const [before] = await tx.select().from(products).where(eq(products.id, productId)).limit(1);
  if (!before) throw new ProductError("Product not found.");

  if (patch.name !== undefined && !patch.name.trim()) {
    throw new ProductError("A product needs a name.");
  }

  const nextSku = patch.sku !== undefined ? patch.sku.trim() || null : undefined;
  if (nextSku && nextSku.toLowerCase() !== (before.sku ?? "").toLowerCase()) {
    // Renaming into a code another product already holds hits the same unique
    // index `createProduct` refuses on. Without this it reaches the driver
    // instead, and the inline editor shows "Update failed" while keeping the
    // value it could not save.
    const [clash] = await tx
      .select({ id: products.id })
      .from(products)
      .where(sql`lower(${products.sku}) = ${nextSku.toLowerCase()}`)
      .limit(1);
    if (clash) throw new ProductError(`${nextSku} is already the code of another product.`);
  }

  await tx
    .update(products)
    .set({
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(nextSku !== undefined ? { sku: nextSku } : {}),
      ...(patch.description !== undefined ? { description: patch.description.trim() || null } : {}),
      ...(patch.unit !== undefined ? { unit: patch.unit.trim() || null } : {}),
      ...(patch.active !== undefined ? { active: patch.active } : {}),
      updatedAt: new Date(),
    })
    .where(eq(products.id, productId));

  await writeAudit(tx, {
    actorUserId,
    action: "product.updated",
    entityType: "product",
    entityId: productId,
    before: { name: before.name, sku: before.sku, active: before.active },
    after: patch,
  });
}

/**
 * Delete a product. Its prices go with it.
 *
 * Quote lines keep their typed description and price and merely lose the link
 * back to the catalogue (ON DELETE SET NULL), so deleting a withdrawn product
 * cannot change what a customer was already quoted. Setting `active = false` is
 * the gentler move and is what the screen offers first.
 */
export async function deleteProduct(
  tx: DbOrTx,
  productId: string,
  actorUserId: string,
): Promise<{ deleted: boolean }> {
  const [before] = await tx.select().from(products).where(eq(products.id, productId)).limit(1);
  if (!before) return { deleted: false };

  await tx.delete(products).where(eq(products.id, productId));
  await writeAudit(tx, {
    actorUserId,
    action: "product.deleted",
    entityType: "product",
    entityId: productId,
    before: { name: before.name, sku: before.sku },
  });
  return { deleted: true };
}

/** Create a price list. The first list created becomes the default. */
export async function createPriceList(
  tx: DbOrTx,
  input: PriceListInput,
  actorUserId: string,
): Promise<{ priceListId: string }> {
  const name = input.name.trim();
  if (!name) throw new ProductError("A price list needs a name.");
  // `resolveCurrency`, not a shape check: the workspace's currency list is a
  // row in `app_settings`, and every other money write in the product already
  // goes through this guard (deals, leads, targets). A price list was the one
  // that did not, so an instance billing only in ZAR could create a USD list —
  // and `createQuote` copies `list.currency` straight onto the quote, which is
  // the customer-facing document. `validation.ts` already claimed the service
  // checked membership; now it does.
  const currency = await resolveCurrency(tx, input.currency);

  const [existing] = await tx.select({ id: priceLists.id }).from(priceLists).limit(1);
  // An instance with one list and no default would show an empty picker, so the
  // first list is the default whether or not the form asked for it.
  const isDefault = input.isDefault ?? !existing;
  if (isDefault) await clearDefaultPriceList(tx);

  const id = newId("pls");
  const inserted = await tx
    .insert(priceLists)
    .values({
      id,
      name,
      department: input.department?.trim() || null,
      currency,
      isDefault,
      active: input.active ?? true,
    })
    .onConflictDoNothing({ target: priceLists.name })
    .returning({ id: priceLists.id });

  if (inserted.length === 0) throw new ProductError(`${name} is already a price list.`);

  await writeAudit(tx, {
    actorUserId,
    action: "price_list.created",
    entityType: "price_list",
    entityId: id,
    after: { name, department: input.department ?? null, currency, isDefault },
  });
  return { priceListId: id };
}

/** Patch a price list. Currency is not patchable — see the validation module. */
export async function updatePriceList(
  tx: DbOrTx,
  priceListId: string,
  patch: PriceListUpdate,
  actorUserId: string,
): Promise<void> {
  const [before] = await tx.select().from(priceLists).where(eq(priceLists.id, priceListId)).limit(1);
  if (!before) throw new ProductError("Price list not found.");

  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name) throw new ProductError("A price list needs a name.");
    if (name !== before.name) {
      const [clash] = await tx
        .select({ id: priceLists.id })
        .from(priceLists)
        .where(eq(priceLists.name, name))
        .limit(1);
      if (clash) throw new ProductError(`${name} is already a price list.`);
    }
  }

  // Only one list may be the default, and the database says so. Clear the old
  // one inside the same transaction or the partial unique index rejects us.
  if (patch.isDefault === true && !before.isDefault) await clearDefaultPriceList(tx);
  if (patch.isDefault === false && before.isDefault) {
    throw new ProductError("Make another list the default instead of unsetting this one.");
  }

  // Retiring the default takes the flag with it — an inactive list is not
  // offered on the quote form, so leaving it as the default is the same as
  // having none.
  const retiringTheDefault = patch.active === false && before.isDefault;

  await tx
    .update(priceLists)
    .set({
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.department !== undefined ? { department: patch.department.trim() || null } : {}),
      ...(patch.isDefault !== undefined ? { isDefault: patch.isDefault } : {}),
      ...(patch.active !== undefined ? { active: patch.active } : {}),
      ...(retiringTheDefault ? { isDefault: false } : {}),
      updatedAt: new Date(),
    })
    .where(eq(priceLists.id, priceListId));
  if (retiringTheDefault) await promoteAnotherDefault(tx);

  await writeAudit(tx, {
    actorUserId,
    action: "price_list.updated",
    entityType: "price_list",
    entityId: priceListId,
    before: { name: before.name, isDefault: before.isDefault, active: before.active },
    after: patch,
  });
}

/**
 * Hand the default to the oldest list still standing.
 *
 * `price_lists_one_default` is a PARTIAL unique index, so it stops two defaults
 * and permits none — and none is the state that hurts: the quote form's price
 * list picker preselects the default, so a workspace with lists but no default
 * starts every quote on whichever one sorts first. Deleting or retiring the
 * default therefore has to pass it on. If nothing active is left there is
 * genuinely nothing to be default, and that is fine.
 */
async function promoteAnotherDefault(tx: DbOrTx): Promise<void> {
  const [next] = await tx
    .select({ id: priceLists.id })
    .from(priceLists)
    .where(eq(priceLists.active, true))
    .orderBy(asc(priceLists.createdAt))
    .limit(1);
  if (!next) return;
  await tx
    .update(priceLists)
    .set({ isDefault: true, updatedAt: new Date() })
    .where(eq(priceLists.id, next.id));
}

/** Take the default flag off whichever list currently holds it. */
async function clearDefaultPriceList(tx: DbOrTx): Promise<void> {
  await tx
    .update(priceLists)
    .set({ isDefault: false, updatedAt: new Date() })
    .where(eq(priceLists.isDefault, true));
}

/** Delete a price list and every price on it. The products themselves stay. */
export async function deletePriceList(
  tx: DbOrTx,
  priceListId: string,
  actorUserId: string,
): Promise<{ deleted: boolean }> {
  const [before] = await tx.select().from(priceLists).where(eq(priceLists.id, priceListId)).limit(1);
  if (!before) return { deleted: false };

  await tx.delete(priceLists).where(eq(priceLists.id, priceListId));
  if (before.isDefault) await promoteAnotherDefault(tx);
  await writeAudit(tx, {
    actorUserId,
    action: "price_list.deleted",
    entityType: "price_list",
    entityId: priceListId,
    before: { name: before.name, currency: before.currency },
  });
  return { deleted: true };
}

/**
 * Set what a product costs on a list. Idempotent: setting the same price twice
 * is one row, which is what lets a re-run of an import or an MCP call be safe.
 *
 * A negative price is refused. A zero price is not — an item thrown in free is
 * a real thing to put on a quote, and it has to be a line so it is visible.
 */
export async function setPrice(
  tx: DbOrTx,
  input: { priceListId: string; productId: string; unitPrice: string },
  actorUserId: string,
): Promise<void> {
  // Parsing lives here rather than in each caller: the browser form, the CSV
  // importer and the MCP tool all hand over a typed amount, and all three want
  // the same sentence back when it is not one.
  let unitPriceCentimes: bigint;
  try {
    unitPriceCentimes = parseAmountToCentimes(input.unitPrice);
  } catch {
    throw new ProductError(`"${input.unitPrice}" is not an amount.`);
  }
  if (unitPriceCentimes < 0n) throw new ProductError("A price cannot be negative.");

  const [list] = await tx
    .select({ id: priceLists.id, name: priceLists.name })
    .from(priceLists)
    .where(eq(priceLists.id, input.priceListId))
    .limit(1);
  if (!list) throw new ProductError("Price list not found.");

  const [product] = await tx
    .select({ id: products.id, name: products.name })
    .from(products)
    .where(eq(products.id, input.productId))
    .limit(1);
  if (!product) throw new ProductError("Product not found.");

  await tx
    .insert(priceListItems)
    .values({
      priceListId: input.priceListId,
      productId: input.productId,
      unitPriceCentimes,
    })
    .onConflictDoUpdate({
      target: [priceListItems.priceListId, priceListItems.productId],
      set: { unitPriceCentimes, updatedAt: new Date() },
    });

  await writeAudit(tx, {
    actorUserId,
    action: "price_list.priced",
    entityType: "price_list",
    entityId: input.priceListId,
    after: {
      productId: input.productId,
      product: product.name,
      unitPriceCentimes: unitPriceCentimes.toString(),
    },
  });
}

/** Take a product off a list. The product and every other list keep going. */
export async function removePrice(
  tx: DbOrTx,
  input: { priceListId: string; productId: string },
  actorUserId: string,
): Promise<{ removed: boolean }> {
  const removed = await tx
    .delete(priceListItems)
    .where(
      and(
        eq(priceListItems.priceListId, input.priceListId),
        eq(priceListItems.productId, input.productId),
      ),
    )
    .returning({ productId: priceListItems.productId });
  if (removed.length === 0) return { removed: false };

  await writeAudit(tx, {
    actorUserId,
    action: "price_list.unpriced",
    entityType: "price_list",
    entityId: input.priceListId,
    before: { productId: input.productId },
  });
  return { removed: true };
}
