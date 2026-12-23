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

/** Money is a string at every boundary. */
interface ProductPriceRow {
  priceListId: string;
  priceListName: string;
  currency: string;
  unitPriceCentimes: string;
}

interface ProductRow {
  id: string;
  sku: string | null;
  name: string;
  description: string | null;
  unit: string | null;
  active: boolean;
  prices: ProductPriceRow[];
}

interface PriceListRow {
  id: string;
  name: string;
  department: string | null;
  currency: string;
  isDefault: boolean;
  active: boolean;
  itemCount: number;
}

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

/** Shared so `countProducts` cannot drift from the list it counts. */
function productListWhere(filters: ProductListFilters) {
  const q = filters.query?.trim();
  return and(
    filters.includeInactive ? undefined : eq(products.active, true),
    q
      ? or(ilike(products.name, `%${q}%`), ilike(products.sku, `%${q}%`), ilike(products.description, `%${q}%`))
      : undefined,
  );
}

/** Two queries, not one join: a product on three price lists would come back three times. */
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
    // Closed by `id`: `products.name` is not unique, and an OFFSET over a partial order can serve a row on two
    // pages or on neither.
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
 * The list is capped, so the length of its array is not the size of the catalogue. Separate rather than a
 * `{ rows, total }` pair because the bare array is also the `list_products` payload and the bundle
 * picker's input.
 */
export async function countProducts(db: DbOrTx, filters: ProductListFilters = {}): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(products)
    .where(productListWhere(filters));
  return row?.n ?? 0;
}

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

/** Only products both active and priced on the list: a rep should not be offered a line with no price. */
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
 * A deliberate refusal: `actionError` passes it to the form as written, while a driver error is hidden
 * behind a fallback.
 */
export class ProductError extends Error {}

export async function createProduct(
  tx: DbOrTx,
  input: ProductInput,
  actorUserId: string,
): Promise<{ productId: string }> {
  // The MCP tool's inputSchema is looser than the form's, so a blank name is refused here for both.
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
    // The unique index is on lower(sku), so a clash is a duplicate code however it was typed.
    .onConflictDoNothing()
    .returning({ id: products.id });

  // Only a SKU can collide: the index is partial, so a product with no code conflicts with nothing.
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
    // The unique index would refuse it too, but as a driver error the inline editor can only show as "Update
    // failed".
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
 * Its prices go with it. Quote lines keep their typed description and price and lose only the catalogue
 * link (ON DELETE SET NULL), so what a customer was quoted never changes.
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

/** The first list created becomes the default. */
export async function createPriceList(
  tx: DbOrTx,
  input: PriceListInput,
  actorUserId: string,
): Promise<{ priceListId: string }> {
  const name = input.name.trim();
  if (!name) throw new ProductError("A price list needs a name.");
  // `resolveCurrency`, not a shape check: `createQuote` copies `list.currency` onto the quote, so a list may
  // only use a currency this instance has.
  const currency = await resolveCurrency(tx, input.currency);

  const [existing] = await tx.select({ id: priceLists.id }).from(priceLists).limit(1);
  // The first list is the default whatever the form asked, or the picker would start empty.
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

/** Currency is not patchable: see the validation module. */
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

  // Clear the old default in the same transaction, or the partial unique index rejects this one.
  if (patch.isDefault === true && !before.isDefault) await clearDefaultPriceList(tx);
  if (patch.isDefault === false && before.isDefault) {
    throw new ProductError("Make another list the default instead of unsetting this one.");
  }

  // An inactive list is not offered on the quote form, so it cannot stay the default.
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
 * `price_lists_one_default` is a partial unique index: it stops two defaults but permits none, and with
 * none every quote starts on whichever list sorts first. So deleting or retiring the default passes it to
 * the oldest active list.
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

async function clearDefaultPriceList(tx: DbOrTx): Promise<void> {
  await tx
    .update(priceLists)
    .set({ isDefault: false, updatedAt: new Date() })
    .where(eq(priceLists.isDefault, true));
}

/** Every price on it goes; the products stay. */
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
 * Idempotent. A negative price is refused; a zero price is not, because an item thrown in free has to be a
 * visible line on the quote.
 */
export async function setPrice(
  tx: DbOrTx,
  input: { priceListId: string; productId: string; unitPrice: string },
  actorUserId: string,
): Promise<void> {
  // Parsed here so the form, the CSV importer and the MCP tool all give the same refusal.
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

/** Only from this list. */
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
