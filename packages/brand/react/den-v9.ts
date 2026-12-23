/** Headless, so Node's tests import it directly. */

export type FigureTone = "plain" | "attention" | "urgent" | "past";

/**
 * `act` washes an attention tile that sits beside its action; `lead` is an overview's lead box. Attention is
 * "needs doing", urgent is "act now", past is a failure nothing can fix.
 */
export function figureClass({ tone = "plain", lead = false, act = false }: { tone?: FigureTone; lead?: boolean; act?: boolean } = {}): string {
  return ["fx-figure", tone !== "plain" && `fx-figure-${tone}`, lead && "fx-figure-lead", act && tone === "attention" && "fx-figure-act"]
    .filter(Boolean)
    .join(" ");
}

/**
 * Preserves repeated parameters and never mutates the input. A bare ? clears the final parameter without
 * navigating to another pathname.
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

/** No dotted rule. */
export function machineLineClass({ compact = false }: { compact?: boolean } = {}): string {
  return ["fx-machine-line", compact && "fx-machine-line-compact"].filter(Boolean).join(" ");
}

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
