import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * In rem, so the app's density (globals.css) reaches a length set from code: an inline `{ height: 168 }`
 * is 168px at any root size.
 */
export const rem = (px: number) => `${px / 16}rem`

/**
 * With or without a scheme ("acme.com", "https://..."). Null for blanks or non-http(s) schemes such as
 * "javascript:".
 */
export function externalHref(raw: string | null | undefined): string | null {
  const v = raw?.trim()
  if (!v) return null
  if (/^https?:\/\//i.test(v)) return v
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return null // Some other scheme: reject.
  return `https://${v.replace(/^\/+/, "")}`
}

export function domainOf(url: string): string {
  return url.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "")
}

/** A 0..1 rate as a whole percentage, or a dash when there is none: 0% would read as a bad day. */
export function formatRate(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`
}
