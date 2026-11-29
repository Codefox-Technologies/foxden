/**
 * The seven den products the showroom can wear, by their token id
 * (`tokens/products.json`), which is also the `data-product` written on
 * <html>. `fox` names the head and lockup files (`assets/den/v9/<fox>.svg`),
 * which are named for the fox, not the product (Arctic is `recall`).
 */
export type DenProduct = { id: string; name: string; descriptor: string; fox: string; colour: string; lab: string };

export const PRODUCTS: readonly DenProduct[] = [
  { id: "fennec", name: "Fennec", descriptor: "CRM", fox: "fennec", colour: "indigo", lab: "fennec-overview" },
  { id: "corsac", name: "Corsac", descriptor: "Sign", fox: "corsac", colour: "lapis", lab: "corsac-documents" },
  { id: "pampas", name: "Pampas", descriptor: "Forms", fox: "pampas", colour: "terracotta", lab: "pampas-forms" },
  { id: "recall", name: "Arctic", descriptor: "Meet", fox: "arctic", colour: "sea-glass teal", lab: "arctic-calendar" },
  { id: "communications", name: "Culpeo", descriptor: "Agent", fox: "culpeo", colour: "calafate", lab: "culpeo-conversation" },
  { id: "cape", name: "Cape", descriptor: "Calls", fox: "cape", colour: "sage", lab: "cape-calls" },
  { id: "library", name: "Vulpes", descriptor: "Library", fox: "vulpes", colour: "claret", lab: "library-documents" },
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

/** The lab, where the 16 reference screens are served (never committed). */
export function labUrl(screen: string): string {
  return `${location.protocol}//${location.hostname}:3021/v2r-v9/${screen}.html`;
}

export const LAB_SCREENS: ReadonlyArray<[string, string, string]> = [
  ["fennec-overview", "Fennec", "overview"],
  ["fennec-opportunities", "Fennec", "collection"],
  ["corsac-documents", "Corsac", "collection"],
  ["corsac-document-pending", "Corsac", "record"],
  ["corsac-builder", "Corsac", "workspace"],
  ["pampas-forms", "Pampas", "collection"],
  ["pampas-results", "Pampas", "overview"],
  ["arctic-calendar", "Arctic", "collection"],
  ["arctic-meeting-summary", "Arctic", "record"],
  ["arctic-meeting-transcript", "Arctic", "record"],
  ["culpeo-conversation", "Culpeo", "workspace (the inbox)"],
  ["culpeo-people", "Culpeo", "overview"],
  ["cape-calls", "Cape", "collection"],
  ["cape-call", "Cape", "record"],
  ["library-documents", "Vulpes", "collection"],
  ["library-document", "Vulpes", "a document page"],
];
