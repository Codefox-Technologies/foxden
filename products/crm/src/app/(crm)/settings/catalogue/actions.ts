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
 * The "Add" forms return their refusal instead of throwing it. `requireAdmin` stays OUTSIDE the try: its
 * `redirect()` throws, and catching that would print NEXT_REDIRECT. The try covers `parsed` as well: a
 * schema failure is a `ProductError` raised before the transaction begins.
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

/** `active` is deliberately absent: withdrawing a product is a decision, with its own button on the row. */
const PRODUCT_INLINE_FIELDS = ["name", "sku", "unit", "description"] as const;
type ProductInlineField = (typeof PRODUCT_INLINE_FIELDS)[number];

/**
 * The refusal is returned: `InlineEdit` renders it under the field and keeps the editor open. A quote line
 * copies the name as its description, which the customer reads.
 */
export async function patchProductFieldAction(
  productId: string,
  field: ProductInlineField,
  value: string,
): Promise<{ error?: string }> {
  const admin = await requireAdmin();
  // `field` arrives from a client component, and zod strips keys it does not know: an unknown name would
  // write an audit row for an empty patch.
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
    // The same entry point as import_records over MCP, with the screen's own mapping.
    const result = await db.transaction((tx) => importProductsCsv(tx, csvText, admin.id, { mapping, priceListId: priceListId || undefined }));
    revalidatePath(PATH);
    return result;
  } catch (e) {
    // A refusal comes back as state so the mapping stays on screen.
    return actionError(e, "Import failed.");
  }
}
