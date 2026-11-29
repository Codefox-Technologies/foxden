"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { requireAdmin } from "@/lib/session";
import { parseCsv, readCsvUpload } from "@/modules/capture/csv";
import {
  type ProductCsvField,
  type ProductImportResult,
  type ProductRowPreview,
  guessProductMapping,
  importProductsCsv,
  previewProductImport,
} from "@/modules/products/csv";
import {
  ProductError,
  createPriceList,
  createProduct,
  deletePriceList,
  deleteProduct,
  removePrice,
  setPrice,
  updatePriceList,
  updateProduct,
} from "@/modules/products/service";
import {
  createBundle,
  deleteBundle,
  removeBundleItem,
  setBundleItem,
  updateBundle,
} from "@/modules/products/bundles";
import {
  bundleInputSchema,
  bundleUpdateSchema,
  priceListInputSchema,
  priceListUpdateSchema,
  productInputSchema,
  productUpdateSchema,
} from "@/modules/products/validation";

/** The catalogue is one page, so one path to revalidate. */
const PATH = "/settings/catalogue";

/** Absent form fields read back as "", which every schema treats as absent. */
function text(formData: FormData, key: string): string | undefined {
  const raw = formData.get(key);
  if (raw === null) return undefined;
  const value = String(raw).trim();
  return value === "" ? undefined : value;
}

function parsed<T>(result: { success: true; data: T } | { success: false; error: { issues: Array<{ message: string }> } }): T {
  if (result.success) return result.data;
  throw new ProductError(result.error.issues[0]?.message ?? "Invalid input");
}

/**
 * The three "Add …" forms return their refusal instead of throwing it.
 *
 * `createProduct`, `createPriceList` and `createBundle` all refuse a name or a
 * code somebody else already holds, in sentences written for a person reading
 * them in a browser — and a `Promise<void>` action has nowhere to put one, so
 * every one of them reached `(crm)/error.tsx`, which replaced the whole
 * catalogue with "Something went wrong" and a hex digest and showed none of the
 * message. This is the shape Currencies and Options were converted to on the
 * 14th, for the same reason.
 *
 * Two details that are load-bearing rather than stylistic. `requireAdmin` stays
 * OUTSIDE the try, because it answers a non-admin with `redirect()`, which
 * throws — catching that would print the string NEXT_REDIRECT in the error
 * paragraph instead of sending them away. And the try covers `parsed` as well
 * as the transaction, because a schema failure is a `ProductError` raised
 * before the transaction ever begins.
 *
 * The per-row actions below are bound to their row and run from its ⋯ menu
 * (`RowActions`): their only reachable refusal is "… not found." on a stale
 * tab, which the menu shows as an error toast.
 */
export async function createProductAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    const input = parsed(
      productInputSchema.safeParse({
        name: String(formData.get("name") ?? ""),
        sku: text(formData, "sku"),
        unit: text(formData, "unit"),
        description: text(formData, "description"),
      }),
    );
    await db.transaction((tx) => createProduct(tx, input, admin.id));
  } catch (err) {
    return actionError(err, "Could not add that product.");
  }
  revalidatePath(PATH);
  return {};
}

/** Fields the inline (double-click) editor may patch on a product. `active` is
 *  deliberately absent: withdrawing a product is a decision rather than a
 *  correction, and it has its own button on the row. */
const PRODUCT_INLINE_FIELDS = ["name", "sku", "unit", "description"] as const;
type ProductInlineField = (typeof PRODUCT_INLINE_FIELDS)[number];

/**
 * Save one product field from the inline editor (bound to productId).
 *
 * The catalogue was write-once from the browser: nothing on the screen ever
 * posted a name, a code, a unit or a description after the product was created,
 * and the importer is no way back either: it fills a blank description or unit
 * and never patches a name or a code on a row that already exists. So a typo,
 * or an ERP export that arrived with its internal prefix on every name, could
 * only be corrected through the MCP `update_product` tool or by deleting the
 * product, which takes its price on every list and its place in every bundle
 * with it. The name matters furthest downstream: a quote line copies it as its
 * description, and that is what the customer reads.
 *
 * It returns the refusal rather than throwing it, because `InlineEdit` renders
 * what comes back under the field and keeps the editor open on the value it
 * could not save — which is what `updateProduct`'s SKU-clash guard was already
 * written for.
 */
export async function patchProductFieldAction(
  productId: string,
  field: ProductInlineField,
  value: string,
): Promise<{ error?: string }> {
  const admin = await requireAdmin();
  // `field` arrives over the wire from a client component, and zod strips keys
  // it does not know — an off-contract name would parse to an empty patch and
  // still write an audit row claiming the product was updated.
  if (!PRODUCT_INLINE_FIELDS.includes(field)) return { error: "Invalid field" };
  const patch = productUpdateSchema.safeParse({ [field]: value });
  if (!patch.success) return { error: patch.error.issues[0]?.message ?? "Invalid input" };
  try {
    await db.transaction((tx) => updateProduct(tx, productId, patch.data, admin.id));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath(PATH);
  return {};
}

/** Withdraw or reinstate a product — the only field its row menu moves. */
export async function updateProductAction(productId: string, active: boolean): Promise<void> {
  const admin = await requireAdmin();
  const patch = parsed(productUpdateSchema.safeParse({ active }));
  await db.transaction((tx) => updateProduct(tx, productId, patch, admin.id));
  revalidatePath(PATH);
}

export async function deleteProductAction(productId: string): Promise<void> {
  const admin = await requireAdmin();
  await db.transaction((tx) => deleteProduct(tx, productId, admin.id));
  revalidatePath(PATH);
}

export async function createPriceListAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    const input = parsed(
      priceListInputSchema.safeParse({
        name: String(formData.get("name") ?? ""),
        department: text(formData, "department"),
        currency: String(formData.get("currency") ?? ""),
      }),
    );
    await db.transaction((tx) => createPriceList(tx, input, admin.id));
  } catch (err) {
    return actionError(err, "Could not add that price list.");
  }
  revalidatePath(PATH);
  return {};
}

/** Make a list the default, or switch it off and on — its row menu's moves. */
export async function updatePriceListAction(
  priceListId: string,
  change: { active?: boolean; isDefault?: boolean },
): Promise<void> {
  const admin = await requireAdmin();
  const patch = parsed(priceListUpdateSchema.safeParse(change));
  await db.transaction((tx) => updatePriceList(tx, priceListId, patch, admin.id));
  revalidatePath(PATH);
}

export async function deletePriceListAction(priceListId: string): Promise<void> {
  const admin = await requireAdmin();
  await db.transaction((tx) => deletePriceList(tx, priceListId, admin.id));
  revalidatePath(PATH);
}

export async function setPriceAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const priceListId = String(formData.get("priceListId") ?? "");
  const productId = String(formData.get("productId") ?? "");
  const unitPrice = String(formData.get("amount") ?? "").trim();
  await db.transaction((tx) => setPrice(tx, { priceListId, productId, unitPrice }, admin.id));
  revalidatePath(PATH);
}

export async function removePriceAction(priceListId: string, productId: string): Promise<void> {
  const admin = await requireAdmin();
  await db.transaction((tx) => removePrice(tx, { priceListId, productId }, admin.id));
  revalidatePath(PATH);
}

export async function createBundleAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    const input = parsed(
      bundleInputSchema.safeParse({
        name: String(formData.get("name") ?? ""),
        description: text(formData, "description"),
      }),
    );
    await db.transaction((tx) => createBundle(tx, input, admin.id));
  } catch (err) {
    return actionError(err, "Could not add that bundle.");
  }
  revalidatePath(PATH);
  return {};
}

/** Switch a bundle off or back on — the only field its row menu moves. */
export async function updateBundleAction(bundleId: string, active: boolean): Promise<void> {
  const admin = await requireAdmin();
  const patch = parsed(bundleUpdateSchema.safeParse({ active }));
  await db.transaction((tx) => updateBundle(tx, bundleId, patch, admin.id));
  revalidatePath(PATH);
}

export async function deleteBundleAction(bundleId: string): Promise<void> {
  const admin = await requireAdmin();
  await db.transaction((tx) => deleteBundle(tx, bundleId, admin.id));
  revalidatePath(PATH);
}

export async function setBundleItemAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const bundleId = String(formData.get("bundleId") ?? "");
  const productId = String(formData.get("productId") ?? "");
  const quantity = String(formData.get("quantity") ?? "1").trim() || "1";
  const positionRaw = formData.get("position");
  await db.transaction((tx) =>
    setBundleItem(
      tx,
      {
        bundleId,
        productId,
        quantity,
        ...(positionRaw === null ? {} : { position: Number(positionRaw) || 0 }),
      },
      admin.id,
    ),
  );
  revalidatePath(PATH);
}

export async function removeBundleItemAction(bundleId: string, productId: string): Promise<void> {
  const admin = await requireAdmin();
  await db.transaction((tx) => removeBundleItem(tx, { bundleId, productId }, admin.id));
  revalidatePath(PATH);
}

interface ProductCsvPreviewResult {
  headers: string[];
  mapping: ProductCsvField[];
  totalRows: number;
  preview: ProductRowPreview[];
  csvText: string;
  error?: string;
}

function emptyProductPreview(error: string): ProductCsvPreviewResult {
  return { headers: [], mapping: [], totalRows: 0, preview: [], csvText: "", error };
}

export async function previewProductCsvAction(formData: FormData): Promise<ProductCsvPreviewResult> {
  await requireAdmin();
  const upload = await readCsvUpload(formData);
  if ("error" in upload) return emptyProductPreview(upload.error);
  const { text: csvText, rows } = upload;
  const headers = rows[0] ?? [];
  const mapping = guessProductMapping(headers);
  const preview = await previewProductImport(db, rows.slice(1, 51), mapping);
  return { headers, mapping, totalRows: rows.length - 1, preview, csvText };
}

export async function remapProductCsvAction(
  csvText: string,
  mapping: ProductCsvField[],
): Promise<ProductCsvPreviewResult> {
  await requireAdmin();
  const rows = parseCsv(csvText);
  const headers = rows[0] ?? [];
  const preview = await previewProductImport(db, rows.slice(1, 51), mapping);
  return { headers, mapping, totalRows: rows.length - 1, preview, csvText };
}

type ProductCsvCommitResult = ProductImportResult | { error: string };

export async function commitProductCsvAction(
  csvText: string,
  mapping: ProductCsvField[],
  priceListId: string,
): Promise<ProductCsvCommitResult> {
  const admin = await requireAdmin();
  try {
    // The same entry point as import_products over MCP, with the screen's own mapping.
    const result = await db.transaction((tx) => importProductsCsv(tx, csvText, admin.id, { mapping, priceListId: priceListId || undefined }));
    revalidatePath(PATH);
    return result;
  } catch (e) {
    // A refusal ("Choose the price list…", "Too many rows…") comes back as
    // state so the mapping stays on screen and the admin can fix it.
    return actionError(e, "Import failed.");
  }
}
