import type { IconName } from "@/packages/brand/react/icons";

/** Client-safe. */
export type PressKind = "call" | "meeting" | "page" | "campaign" | "post" | "growth-page" | "testimonial";

export interface PressSource {
  /** A material id (`recall:meeting/...`), a Growth id (`growth:page/...`) or a testimonial id (`tsm_...`). */
  id: string;
  kind: PressKind;
  title: string;
  sub?: string | null;
}

export const PRESS_ICON: Record<PressKind, IconName> = {
  call: "phone",
  meeting: "video",
  page: "file-text",
  campaign: "mail",
  post: "megaphone",
  "growth-page": "layout",
  testimonial: "text-quote",
};

export const isMaterial = (s: PressSource) => s.kind === "call" || s.kind === "meeting" || s.kind === "page";
export const isGrowth = (s: PressSource) => s.id.startsWith("growth:");
export const isQuote = (s: PressSource) => s.kind === "testimonial";

export interface PressLimits {
  material: number;
  growth: number;
  quotes: number;
}
export const POST_LIMITS: PressLimits = { material: 5, growth: 1, quotes: 1 };
export const PAGE_LIMITS: PressLimits = { material: 5, growth: 1, quotes: 3 };
/** Material only: the page's other blocks are already read, and a quote is a block of its own. */
export const BLOCK_LIMITS: PressLimits = { material: 5, growth: 0, quotes: 0 };
