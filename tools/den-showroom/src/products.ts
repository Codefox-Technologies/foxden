/**
 * The den products the showroom can wear, by their token id
 * (`tokens/products.json`), which is also the `data-product` written on
 * <html>. `fox` names the head and lockup files (`assets/den/v9/<fox>.svg`),
 * which are named for the fox, not the product (Arctic is `recall`).
 */
export type DenProduct = { id: string; name: string; descriptor: string; fox: string; colour: string };

export const PRODUCTS: readonly DenProduct[] = [
  { id: "fennec", name: "Fennec", descriptor: "CRM", fox: "fennec", colour: "indigo" },
  { id: "corsac", name: "Corsac", descriptor: "Sign", fox: "corsac", colour: "lapis" },
  { id: "pampas", name: "Pampas", descriptor: "Forms", fox: "pampas", colour: "terracotta" },
  { id: "recall", name: "Arctic", descriptor: "Meet", fox: "arctic", colour: "sea-glass teal" },
  { id: "communications", name: "Culpeo", descriptor: "Agent", fox: "culpeo", colour: "calafate" },
  { id: "cape", name: "Cape", descriptor: "Calls", fox: "cape", colour: "sage" },
  { id: "library", name: "Vulpes", descriptor: "Library", fox: "vulpes", colour: "claret" },
  { id: "growth", name: "Swift", descriptor: "Growth", fox: "swift", colour: "emerald" },
  { id: "sechura", name: "Sechura", descriptor: "Work", fox: "sechura", colour: "violet" },
];

const v9Marks = import.meta.glob("@brand/assets/den/v9/*.svg", { query: "?url", import: "default", eager: true }) as Record<string, string>;
const marks = import.meta.glob("@brand/assets/den/*.svg", { query: "?url", import: "default", eager: true }) as Record<string, string>;

function pick(files: Record<string, string>, name: string): string | undefined {
  return Object.entries(files).find(([path]) => path.endsWith(`/${name}.svg`))?.[1];
}

/** The v9 file when lane L1 has shipped it, else today's file, else nothing. */
export function markUrl(fox: string, kind: "head" | "on-dark" | "on-light", v9: boolean): string | undefined {
  const name = kind === "head" ? fox : `${fox}-lockup-${kind}`;
  return (v9 ? pick(v9Marks, name) : undefined) ?? pick(marks, name);
}
