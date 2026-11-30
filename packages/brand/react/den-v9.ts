/**
 * The headless half of the den canon v9 components (Figures.tsx,
 * MachineLine.tsx, Help.tsx): the class names they put on an element and the
 * rules they follow, kept here so Node's tests import them directly.
 */
import { FEEDBACK_MESSAGES } from "./messages/feedback.ts";
import { PALETTE_MESSAGES } from "./messages/palette.ts";

export type FigureTone = "plain" | "attention" | "urgent" | "past";

/**
 * A figure's classes. `act` washes an attention tile that sits beside its
 * action; `lead` is an overview's lead box. Tone words are the canon's:
 * attention is "needs doing" (a topaz edge), urgent is "act now" (a ruby
 * hairline on white), past is a failure nothing can fix (a ruby figure, no
 * edge).
 */
export function figureClass({ tone = "plain", lead = false, act = false }: { tone?: FigureTone; lead?: boolean; act?: boolean } = {}): string {
  return ["fx-figure", tone !== "plain" && `fx-figure-${tone}`, lead && "fx-figure-lead", act && tone === "attention" && "fx-figure-act"]
    .filter(Boolean)
    .join(" ");
}

/** What a toned figure says aloud, since its edge and colour say nothing to a screen reader: the English of
 * `messages.feedback.figureTones`, which Figure reads (its `words` prop translates them). */
export const FIGURE_TONE_WORDS: Record<Exclude<FigureTone, "plain">, string> = FEEDBACK_MESSAGES.figureTones;

/**
 * A filter figure and the list's filter are one filter with two ways in
 * (7.1). The figure shows pressed while its value holds, however it was
 * set; pressing it sets the value, and pressing it again clears it. The
 * values are `FilterMenu`'s (`values` + `onValuesChange`), so the token
 * beside Filter appears and goes with it.
 */
export function figurePressed(values: Readonly<Record<string, string>>, facet: string, value: string): boolean {
  return values[facet] === value;
}

export function pressFigure(values: Readonly<Record<string, string>>, facet: string, value: string): Record<string, string> {
  return { ...values, [facet]: figurePressed(values, facet, value) ? "" : value };
}

/** A same-page filter link. Preserve repeated parameters and never mutate the input.
 * A bare ? clears the final parameter without navigating to another pathname.
 */
export function figureHref(params: string | URLSearchParams | Readonly<Record<string, string | readonly string[] | undefined>>, facet: string, value: string): string {
  const next = typeof params === "string" || params instanceof URLSearchParams ? new URLSearchParams(params) : new URLSearchParams();
  if (typeof params !== "string" && !(params instanceof URLSearchParams)) {
    for (const [key, values] of Object.entries(params)) {
      if (values !== undefined) for (const item of typeof values === "string" ? [values] : values) next.append(key, item);
    }
  }
  if (next.get(facet) === value) next.delete(facet);
  else next.set(facet, value);
  return `?${next.toString()}`;
}

/** The machine line's classes. It has no dotted rule: the owner ruled the dots out. */
export function machineLineClass({ compact = false }: { compact?: boolean } = {}): string {
  return ["fx-machine-line", compact && "fx-machine-line-compact"].filter(Boolean).join(" ");
}

/** Help says so when no docs site is set, rather than drawing a dead link (7.8, 10).
 * The English of messages.palette.noDocs, which Help reads. */
export const NO_DOCS_LINE = PALETTE_MESSAGES.noDocs;

/** The public docs, which Help opens when an install sets no docs address of its own. */
export const PUBLIC_DOCS = "https://docs.codefox.ai";

/** A docs link only for an absolute http(s) URL; anything else is "not set". */
export function docsHref(value: string | null | undefined): string | null {
  const v = value?.trim();
  if (!v) return null;
  try {
    const url = new URL(v);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}
