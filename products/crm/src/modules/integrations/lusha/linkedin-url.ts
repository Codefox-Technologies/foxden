/** No database or env imports: used on client and server. */

/** `linkedin.com/in/<slug>`. */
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

/**
 * `linkedin.com/company/<slug>`. Parsed, so it never accepts a URL that `canonicalLinkedin` would throw
 * on.
 */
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
 * Capped at 300, the `linkedinUrl` limit in companyUpdateSchema and contactUpdateSchema: the slug is
 * untrusted and the columns have no length limit, so a longer value would save and then break the edit
 * form that posts it back.
 */
export function canonicalLinkedin(raw: string): string {
  const u = new URL(raw.trim());
  const slug = u.pathname.split("/").filter(Boolean).slice(0, 2).join("/");
  return `https://www.linkedin.com/${slug}`.slice(0, 300);
}
