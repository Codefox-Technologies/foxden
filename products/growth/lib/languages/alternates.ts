/**
 * A sitemap's alternates: for each listed page or post whose group has another listed one, its group's addresses by
 * language, itself among them. Only what the same sitemap lists is named, and only in a language the company has on.
 */
export function sitemapAlternates(listed: ReadonlyArray<{ id: string; language: string; translationOf: string | null; loc: string }>, on: readonly string[]): Map<string, string> {
  const groups = new Map<string, Array<{ language: string; loc: string }>>();
  for (const p of listed) if (on.includes(p.language)) groups.set(p.translationOf ?? p.id, [...(groups.get(p.translationOf ?? p.id) ?? []), { language: p.language, loc: p.loc }]);
  const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
  const out = new Map<string, string>();
  for (const p of listed) {
    const group = groups.get(p.translationOf ?? p.id);
    if (!group || group.length < 2 || !on.includes(p.language)) continue;
    out.set(p.id, group.map((g) => `<xhtml:link rel="alternate" hreflang="${xml(g.language)}" href="${xml(g.loc)}"/>`).join(""));
  }
  return out;
}
