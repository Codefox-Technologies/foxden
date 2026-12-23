import { BOARD_COLOURS, BOARD_ICONS, type BoardColour } from "@/lib/ui/board-look";

/** Client-safe. None of it changes what the template installs. */
export const TEMPLATE_CATEGORIES = [
  { key: "sales", name: "Sales and customers" },
  { key: "projects", name: "Projects and product" },
  { key: "marketing", name: "Marketing and content" },
  { key: "people", name: "People and HR" },
  { key: "operations", name: "Operations" },
  { key: "management", name: "Management" },
] as const;
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number]["key"];
export const CATEGORY_KEYS = TEMPLATE_CATEGORIES.map((c) => c.key) as unknown as readonly [TemplateCategory, ...TemplateCategory[]];

export const categoryName = (key: string): string => TEMPLATE_CATEGORIES.find((c) => c.key === key)?.name ?? "Other";

export const TEMPLATE_ICONS = [...BOARD_ICONS, "handshake", "message", "map", "bug", "share", "userplus", "laptop", "ticket", "flag", "list", "store"] as const;
export type TemplateIcon = (typeof TEMPLATE_ICONS)[number];
export { BOARD_COLOURS as TEMPLATE_COLOURS };
export interface TemplateLook { category: TemplateCategory; icon: TemplateIcon; colour: BoardColour }
