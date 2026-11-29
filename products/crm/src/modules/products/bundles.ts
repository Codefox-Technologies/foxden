import { and, asc, eq, ilike, inArray, or } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { bundleItems, bundles, priceListItems, priceLists, products } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { ProductError } from "./service";
import type { BundleInput, BundleUpdate } from "./validation";

/** One member of a bundle, with enough to render the row. */
interface BundleItemRow {
  productId: string;
  sku: string | null;
  name: string;
  unit: string | null;
  active: boolean;
  quantity: string;
  position: number;
}

/** A bundle with what is in it, in the order the author put it. */
interface BundleRow {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  items: BundleItemRow[];
}

/**
 * One line a bundle expands into, priced against a chosen list.
 *
 * `unitPriceCentimes` is null when the list carries no price for that product.
 * The caller decides what to do about it — the quote builder shows the line and
 * asks for a price rather than dropping a member on the floor silently.
 */
interface ExpandedBundleLine {
  productId: string;
  sku: string | null;
  description: string;
  unit: string | null;
  quantity: string;
  unitPriceCentimes: string | null;
}

/**
 * Bundles, name order, each with its members.
 *
 * Two queries rather than one join, same reason as the catalogue: a bundle of
 * four products would come back four times and the fold would have to undo it.
 */
export async function listBundles(
  db: DbOrTx,
  filters: { query?: string; includeInactive?: boolean; limit?: number; offset?: number } = {},
): Promise<BundleRow[]> {
  const q = filters.query?.trim();
  const rows = await db
    .select({
      id: bundles.id,
      name: bundles.name,
      description: bundles.description,
      active: bundles.active,
    })
    .from(bundles)
    .where(
      and(
        filters.includeInactive ? undefined : eq(bundles.active, true),
        q ? or(ilike(bundles.name, `%${q}%`), ilike(bundles.description, `%${q}%`)) : undefined,
      ),
    )
    .orderBy(asc(bundles.name), asc(bundles.id))
    .limit(filters.limit ?? 200)
    .offset(filters.offset ?? 0);

  if (rows.length === 0) return [];

  const members = await db
    .select({
      bundleId: bundleItems.bundleId,
      productId: products.id,
      sku: products.sku,
      name: products.name,
      unit: products.unit,
      active: products.active,
      quantity: bundleItems.quantity,
      position: bundleItems.position,
    })
    .from(bundleItems)
    .innerJoin(products, eq(products.id, bundleItems.productId))
    .where(
      inArray(
        bundleItems.bundleId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(bundleItems.position), asc(products.name), asc(products.id));

  const byBundle = new Map<string, BundleItemRow[]>();
  for (const m of members) {
    const list = byBundle.get(m.bundleId) ?? [];
    const { bundleId: _bundleId, ...item } = m;
    list.push(item);
    byBundle.set(m.bundleId, list);
  }

  return rows.map((r) => ({ ...r, items: byBundle.get(r.id) ?? [] }));
}

/**
 * Turn a bundle into the lines a quote would carry, priced against one list.
 *
 * This is the whole point of a bundle. What comes back is a copy: nothing here
 * links a quote line back to the bundle, so editing the bundle afterwards
 * cannot reach into a quote a customer already has.
 *
 * Withdrawn products are still expanded. A bundle that names one is a bundle
 * that needs fixing, and silently shortening it would hide that from the rep
 * mid-quote.
 */
export async function expandBundle(
  db: DbOrTx,
  bundleId: string,
  priceListId: string,
): Promise<ExpandedBundleLine[]> {
  const [bundle] = await db.select({ id: bundles.id }).from(bundles).where(eq(bundles.id, bundleId)).limit(1);
  if (!bundle) throw new ProductError("Bundle not found.");
  const [list] = await db
    .select({ id: priceLists.id })
    .from(priceLists)
    .where(eq(priceLists.id, priceListId))
    .limit(1);
  if (!list) throw new ProductError("Price list not found.");

  const rows = await db
    .select({
      productId: products.id,
      sku: products.sku,
      description: products.name,
      unit: products.unit,
      quantity: bundleItems.quantity,
      unitPriceCentimes: priceListItems.unitPriceCentimes,
    })
    .from(bundleItems)
    .innerJoin(products, eq(products.id, bundleItems.productId))
    .leftJoin(
      priceListItems,
      and(
        eq(priceListItems.productId, bundleItems.productId),
        eq(priceListItems.priceListId, priceListId),
      ),
    )
    .where(eq(bundleItems.bundleId, bundleId))
    .orderBy(asc(bundleItems.position), asc(products.name), asc(products.id));

  return rows.map((r) => ({
    ...r,
    unitPriceCentimes: r.unitPriceCentimes === null ? null : r.unitPriceCentimes.toString(),
  }));
}

/** Create a bundle. Empty to begin with — members go on with `setBundleItem`. */
export async function createBundle(
  tx: DbOrTx,
  input: BundleInput,
  actorUserId: string,
): Promise<{ bundleId: string }> {
  const name = input.name.trim();
  if (!name) throw new ProductError("A bundle needs a name.");

  const id = newId("bnd");
  const inserted = await tx
    .insert(bundles)
    .values({ id, name, description: input.description?.trim() || null, active: input.active ?? true })
    .onConflictDoNothing({ target: bundles.name })
    .returning({ id: bundles.id });
  if (inserted.length === 0) throw new ProductError(`${name} is already a bundle.`);

  await writeAudit(tx, {
    actorUserId,
    action: "bundle.created",
    entityType: "bundle",
    entityId: id,
    after: { name },
  });
  return { bundleId: id };
}

/** Patch a bundle's own fields. Its members are managed separately. */
export async function updateBundle(
  tx: DbOrTx,
  bundleId: string,
  patch: BundleUpdate,
  actorUserId: string,
): Promise<void> {
  const [before] = await tx.select().from(bundles).where(eq(bundles.id, bundleId)).limit(1);
  if (!before) throw new ProductError("Bundle not found.");

  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name) throw new ProductError("A bundle needs a name.");
    // Renaming into a name already taken hits the same unique constraint
    // `createBundle` refuses on; catching it here keeps the message readable.
    if (name !== before.name) {
      const [clash] = await tx
        .select({ id: bundles.id })
        .from(bundles)
        .where(eq(bundles.name, name))
        .limit(1);
      if (clash) throw new ProductError(`${name} is already a bundle.`);
    }
  }

  await tx
    .update(bundles)
    .set({
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.description !== undefined ? { description: patch.description.trim() || null } : {}),
      ...(patch.active !== undefined ? { active: patch.active } : {}),
      updatedAt: new Date(),
    })
    .where(eq(bundles.id, bundleId));

  await writeAudit(tx, {
    actorUserId,
    action: "bundle.updated",
    entityType: "bundle",
    entityId: bundleId,
    before: { name: before.name, active: before.active },
    after: patch,
  });
}

/** Delete a bundle. Its membership rows go; the products stay. */
export async function deleteBundle(
  tx: DbOrTx,
  bundleId: string,
  actorUserId: string,
): Promise<{ deleted: boolean }> {
  const [before] = await tx.select().from(bundles).where(eq(bundles.id, bundleId)).limit(1);
  if (!before) return { deleted: false };

  await tx.delete(bundles).where(eq(bundles.id, bundleId));
  await writeAudit(tx, {
    actorUserId,
    action: "bundle.deleted",
    entityType: "bundle",
    entityId: bundleId,
    before: { name: before.name },
  });
  return { deleted: true };
}

/**
 * Put a product in a bundle, or change how many of it. Idempotent — the pair is
 * the key, so calling it again sets the quantity rather than adding a row.
 */
export async function setBundleItem(
  tx: DbOrTx,
  input: { bundleId: string; productId: string; quantity: string; position?: number },
  actorUserId: string,
): Promise<void> {
  // Shape first, then value. `Number()` happily accepts "1e9", " 2 " and
  // "Infinity"; numeric(12,3) accepts none of them, so the driver would raise
  // instead of the service, and "0.0001" would round to 0.000 and quote nothing.
  if (
    !/^\d{1,9}(\.\d{1,3})?$/.test(input.quantity.trim()) ||
    !(Number(input.quantity) > 0)
  ) {
    throw new ProductError("A bundle line needs a quantity greater than zero.");
  }

  const [bundle] = await tx.select({ id: bundles.id }).from(bundles).where(eq(bundles.id, input.bundleId)).limit(1);
  if (!bundle) throw new ProductError("Bundle not found.");
  const [product] = await tx
    .select({ id: products.id, name: products.name })
    .from(products)
    .where(eq(products.id, input.productId))
    .limit(1);
  if (!product) throw new ProductError("Product not found.");

  await tx
    .insert(bundleItems)
    .values({
      bundleId: input.bundleId,
      productId: input.productId,
      quantity: input.quantity,
      position: input.position ?? 0,
    })
    .onConflictDoUpdate({
      target: [bundleItems.bundleId, bundleItems.productId],
      set: {
        quantity: input.quantity,
        ...(input.position === undefined ? {} : { position: input.position }),
      },
    });

  await writeAudit(tx, {
    actorUserId,
    action: "bundle.item_set",
    entityType: "bundle",
    entityId: input.bundleId,
    after: { productId: input.productId, product: product.name, quantity: input.quantity },
  });
}

/** Take a product out of a bundle. Every other bundle keeps it. */
export async function removeBundleItem(
  tx: DbOrTx,
  input: { bundleId: string; productId: string },
  actorUserId: string,
): Promise<{ removed: boolean }> {
  const removed = await tx
    .delete(bundleItems)
    .where(and(eq(bundleItems.bundleId, input.bundleId), eq(bundleItems.productId, input.productId)))
    .returning({ productId: bundleItems.productId });
  if (removed.length === 0) return { removed: false };

  await writeAudit(tx, {
    actorUserId,
    action: "bundle.item_removed",
    entityType: "bundle",
    entityId: input.bundleId,
    before: { productId: input.productId },
  });
  return { removed: true };
}
