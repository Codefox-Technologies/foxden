/** The page's own picture, never a stand-in. Null when the page has none. */
export function firstPicture(doc: { blocks: readonly unknown[] }): string | null {
  const walk = (v: unknown): string | null => {
    if (Array.isArray(v)) {
      for (const x of v) {
        const found = walk(x);
        if (found) return found;
      }
      return null;
    }
    if (!v || typeof v !== "object") return null;
    const o = v as Record<string, unknown>;
    if (typeof o.src === "string" && o.src) return o.src;
    for (const k of Object.keys(o)) {
      if (k === "src") continue;
      const found = walk(o[k]);
      if (found) return found;
    }
    return null;
  };
  return walk(doc.blocks);
}

/** The page's own words, never a stand-in. Null when the page has none. */
export function firstHeading(doc: { blocks: readonly unknown[] }): string | null {
  for (const b of doc.blocks) {
    if (!b || typeof b !== "object") continue;
    const o = b as Record<string, unknown>;
    if (o.type === "hero" && typeof o.heading === "string" && o.heading.trim()) return o.heading.trim();
    if (o.type === "heading" && Array.isArray(o.content)) {
      const words = o.content.map((n) => (n && typeof n === "object" && typeof (n as { text?: unknown }).text === "string" ? (n as { text: string }).text : "")).join("").trim();
      if (words) return words;
    }
  }
  return null;
}
