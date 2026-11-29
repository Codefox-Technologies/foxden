import type { Theme } from "./schema";

export const THEME_PRESETS: ReadonlyArray<{
  id: "den" | "editorial" | "dark" | "minimal" | "signal" | "grove" | "contrast";
  name: string;
  theme: Partial<Theme>;
}> = [
  {
    id: "den",
    name: "Den",
    theme: { accent: "#A4604E", background: "#FAF8F5", text: "#221F1A", border: "#D8D2C6", radius: 8 },
  },
  {
    id: "editorial",
    name: "Editorial",
    // paper-white, serif, near-square corners; the accent is the brand's ink shade
    theme: { accent: "#814839", onAccent: "#FFFFFF", background: "#FFFFFF", text: "#1A1A1A", border: "#D8D2C6", radius: 2, density: "relaxed", fontFamily: "Georgia, 'Times New Roman', serif" },
  },
  {
    id: "dark",
    name: "Dark",
    // warm dark ground with the brand's dark-surface accent (#DA9580, not a lightened guess)
    theme: { background: "#221F1A", text: "#F5F1E8", border: "#4A443B", accent: "#DA9580", onAccent: "#221F1A" },
  },
  {
    id: "minimal",
    name: "Minimal",
    // austere in surface (true white, square corners, compact) — never in conviction:
    // the CTA stays solid; an outlined primary reads as a form that doubts itself
    theme: { background: "#FFFFFF", text: "#1A1A1A", border: "#C9C4BA", radius: 0, density: "compact", fontFamily: "system-ui, sans-serif" },
  },
  {
    id: "signal",
    name: "Signal",
    // the one confident, non-warm preset: a saturated product blue on a cool paper.
    // Rounder than den on purpose — this is the look a SaaS onboarding form wants.
    theme: { accent: "#2F4FE0", onAccent: "#FFFFFF", background: "#F5F6FB", text: "#141A33", border: "#D5D9EA", radius: 12, fontFamily: "system-ui, sans-serif" },
  },
  {
    id: "grove",
    name: "Grove",
    // calm and institutional — the register a consent form, an application or an
    // intake wants when blue reads too much like a product and warm reads too casual
    theme: { accent: "#1F6B4A", onAccent: "#FFFFFF", background: "#F4F7F3", text: "#16211B", border: "#D2DDD4", radius: 6, density: "relaxed" },
  },
  {
    id: "contrast",
    name: "Contrast",
    // accessibility-first, not a style: 21:1 body text, an 8:1 accent, and a border
    // that clears 3:1 on white. Reach for it when the form has to pass an audit.
    theme: { accent: "#0B4F9C", onAccent: "#FFFFFF", background: "#FFFFFF", text: "#000000", border: "#767676", radius: 4, fontFamily: "system-ui, sans-serif" },
  },
];

export function resolveTheme(theme: Theme, override?: Partial<Theme>): Theme {
  const preset = THEME_PRESETS.find((candidate) => candidate.id === theme.presetId);
  return { ...preset?.theme, ...theme, ...override };
}
