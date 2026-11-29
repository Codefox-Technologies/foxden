/**
 * The catalogue import's columns and their words, apart from the import itself: the import wizard is a client component, and
 * `./csv` reaches the database, the job queue and, through them, server-only modules a browser bundle cannot
 * hold (a build fails on them).
 */
export type ProductCsvField = "sku" | "name" | "description" | "unit" | "price" | "skip";

export const PRODUCT_CSV_FIELD_LABELS: Record<ProductCsvField, string> = {
  sku: "Code / SKU",
  name: "Name",
  description: "Description",
  unit: "Unit",
  price: "Price",
  skip: "(ignore)",
};
