import { z } from "zod/v3";

/**
 * The catalogue's own shapes. Kept next to the module rather than beside the
 * actions, so the MCP tools and the browser forms validate against one schema.
 *
 * Caps are generous but real: a SKU is a code, a name is a line on a quote, and
 * a description is a paragraph. Anything longer is a paste accident.
 */
export const productInputSchema = z.object({
  name: z.string().trim().min(1, "A product needs a name").max(200),
  sku: z.string().trim().max(60).optional(),
  description: z.string().max(2000).optional(),
  unit: z.string().trim().max(40).optional(),
  active: z.boolean().optional(),
});

export type ProductInput = z.infer<typeof productInputSchema>;

/** Patch for the inline editor — every field optional, same caps. */
export const productUpdateSchema = productInputSchema.partial();

export type ProductUpdate = z.infer<typeof productUpdateSchema>;

/**
 * A price list is a named set of prices in one currency.
 *
 * `currency` is validated as a shape (three letters) rather than against a
 * fixed list: which currencies an instance uses is a runtime setting, not
 * something this schema gets to decide. The service checks membership.
 */
export const priceListInputSchema = z.object({
  name: z.string().trim().min(1, "A price list needs a name").max(120),
  department: z.string().trim().max(120).optional(),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, "A currency is a three-letter code, like USD"),
  isDefault: z.boolean().optional(),
  active: z.boolean().optional(),
});

export type PriceListInput = z.infer<typeof priceListInputSchema>;

/**
 * Currency is absent from the patch on purpose. Re-denominating a list after
 * prices are on it would silently reprice every one of them — the honest move
 * is a new list, so there is nothing here to do it with.
 */
export const priceListUpdateSchema = priceListInputSchema.omit({ currency: true }).partial();

export type PriceListUpdate = z.infer<typeof priceListUpdateSchema>;

/**
 * A bundle is a name and a description; what is in it is managed line by line,
 * so there is nothing here for its members.
 */
export const bundleInputSchema = z.object({
  name: z.string().trim().min(1, "A bundle needs a name").max(120),
  description: z.string().max(2000).optional(),
  active: z.boolean().optional(),
});

export type BundleInput = z.infer<typeof bundleInputSchema>;

export const bundleUpdateSchema = bundleInputSchema.partial();

export type BundleUpdate = z.infer<typeof bundleUpdateSchema>;
