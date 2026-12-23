/**
 * Apart from the import itself: the wizard is a client component, and `./csv` reaches the database and
 * server-only modules, which fail a browser bundle.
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
