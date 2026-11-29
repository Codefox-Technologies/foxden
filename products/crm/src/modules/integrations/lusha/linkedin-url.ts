/** Pure LinkedIn-URL helpers — no DB/env imports, so they're unit-testable and
 * safe to use from client + server + capture service alike. */

/** True for a real LinkedIn member-profile URL (`linkedin.com/in/<slug>`). */
export function isLinkedinProfileUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) return false;
    return /^\/in\/[^/]+/.test(u.pathname);
  } catch {
    return false;
  }
}

/** True for a real LinkedIn company-page URL (`linkedin.com/company/<slug>`).
 * Parse-based like its profile twin, so it can never accept a URL that
 * `canonicalLinkedin` would then throw on. */
export function isLinkedinCompanyUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) return false;
    return /^\/company\/[^/]+/.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * Drop query/tracking noise → canonical `https://www.linkedin.com/in/<slug>` (or
 * `/company/<slug>`). Bounded to 300 chars — the `linkedinUrl` cap in BOTH
 * companyUpdateSchema and contactUpdateSchema — because the slug comes from an
 * untrusted URL and neither the contacts nor companies column has a length
 * constraint: an over-long value persists silently, then bricks the edit form that
 * re-posts it through the schema. Capping at the one chokepoint covers every caller.
 */
export function canonicalLinkedin(raw: string): string {
  const u = new URL(raw.trim());
  const slug = u.pathname.split("/").filter(Boolean).slice(0, 2).join("/"); // in/<slug>
  return `https://www.linkedin.com/${slug}`.slice(0, 300);
}
