import { widgetFormat, type OverviewFormat } from "@/modules/settings/overview-cards";
import type { BuilderCatalog } from "./widget-builder";

/** One of the Overview's own cards, offered beside the widgets (the Overview's gallery). */
export type PageCard = { key: string; title: string; description: string };

/** One choice in Add a card's gallery: its category, its words, and the widget it adds. */
type GalleryOption = { key: string; group: string; title: string; description: string; draft: Record<string, unknown> & { title: string; w: number } };

const FORMAT_NAMES: Record<OverviewFormat, string> = { number: "Numbers", time: "Over time", breakdown: "Breakdowns", table: "Tables" };

/**
 * Everything Add a card offers, in the order the gallery groups it (Corwin,
 * "a gallery with search and categories"): the page's own cards, the
 * Sales cycle numbers, today's panels, then the catalogue's report widgets by
 * the shape they draw. The one place a new kind of card joins the gallery;
 * the gallery itself only searches and groups what this returns.
 */
export function galleryOptions(catalog: BuilderCatalog, cards: readonly PageCard[] = [], salesGroup = "Sales cycle"): GalleryOption[] {
  const builtin = (b: BuilderCatalog["builtins"][number], group: string): GalleryOption => ({
    key: `builtin:${b.id}`,
    group,
    title: b.title,
    description: b.description,
    draft: { kind: "builtin", title: b.title, w: b.w, config: { builtin: b.id } },
  });
  return [
    ...cards.map((c) => ({ key: `card:${c.key}`, group: "On this page", title: c.title, description: c.description, draft: { kind: "card", title: c.title, w: 12, config: { card: c.key } } })),
    ...catalog.builtins.filter((b) => b.group).map((b) => builtin(b, salesGroup)),
    ...catalog.builtins.filter((b) => !b.group).map((b) => builtin(b, "Panels")),
    ...catalog.presets.map((p) => ({
      key: `preset:${p.key}`,
      group: FORMAT_NAMES[widgetFormat(p.config)],
      title: p.title,
      description: p.description,
      draft: { kind: "report", title: p.title, w: p.w, config: p.config },
    })),
  ];
}
