import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** A length set from code, in rem, so the app's density (globals.css) reaches
 * it as it reaches the stylesheet: an inline `{ height: 168 }` is 168px at any
 * root size. */
export const rem = (px: number) => `${px / 16}rem`

/** Build a safe href from an external address the user may paste with or
 * without a scheme ("acme.com", "linkedin.com/in/x", "https://..."). Returns
 * null for blanks or non-http(s) schemes (e.g. "javascript:") so callers can
 * skip rendering. */
export function externalHref(raw: string | null | undefined): string | null {
  const v = raw?.trim()
  if (!v) return null
  if (/^https?:\/\//i.test(v)) return v
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return null // some other scheme — reject
  return `https://${v.replace(/^\/+/, "")}`
}

/** "https://www.northwind.example/" reads as "northwind.example": a website as the
 * Companies list and a company's page print it. */
export function domainOf(url: string): string {
  return url.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "")
}

/** A 0..1 rate as a whole percentage, or "—" when there is no rate: an
 * undefined ratio (nothing to divide by) drawn as 0% is indistinguishable from
 * a bad day. */
export function formatRate(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`
}
