import { z } from "zod/v3";

export const productInputSchema = z.object({
  name: z.string().trim().min(1, "A product needs a name").max(200),
  sku: z.string().trim().max(60).optional(),
  description: z.string().max(2000).optional(),
  unit: z.string().trim().max(40).optional(),
  active: z.boolean().optional(),
});

export type ProductInput = z.infer<typeof productInputSchema>;

export const productUpdateSchema = productInputSchema.partial();

export type ProductUpdate = z.infer<typeof productUpdateSchema>;

/**
 * `currency` is checked for shape only; which currencies an instance uses is a setting, so the service
 * checks membership.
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
 * Currency is absent on purpose: re-denominating a list would silently reprice everything on it. Make a
 * new list instead.
 */
export const priceListUpdateSchema = priceListInputSchema.omit({ currency: true }).partial();

export type PriceListUpdate = z.infer<typeof priceListUpdateSchema>;

export const bundleInputSchema = z.object({
  name: z.string().trim().min(1, "A bundle needs a name").max(120),
  description: z.string().max(2000).optional(),
  active: z.boolean().optional(),
});

export type BundleInput = z.infer<typeof bundleInputSchema>;

export const bundleUpdateSchema = bundleInputSchema.partial();

export type BundleUpdate = z.infer<typeof bundleUpdateSchema>;
