import { createHash } from "node:crypto";
import type { AdAccountPlatform } from "@/lib/db/schema";

/**
 * Hashed on this server, so only the hash leaves. Every platform trims and lower-cases; Google also folds Gmail
 * addresses (dots before the `@` and anything after a `+` taken out, for gmail.com and googlemail.com only). LinkedIn
 * takes names in plain text beside the hash, and a company by its name and email domain.
 */

export const sha256 = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

export function normaliseEmail(platform: AdAccountPlatform, raw: string): string {
  const email = raw.trim().toLowerCase();
  if (platform !== "google") return email;
  const at = email.lastIndexOf("@");
  if (at < 1) return email;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (domain !== "gmail.com" && domain !== "googlemail.com") return email;
  return `${local.split("+")[0]!.replace(/\./g, "")}@${domain}`;
}

export const hashEmail = (platform: AdAccountPlatform, raw: string): string => sha256(normaliseEmail(platform, raw));

/** LinkedIn takes at most 35 characters. */
export const linkedInName = (s: string | null): string | null => {
  const t = (s ?? "").trim().slice(0, 35);
  return t || null;
};

/** The sync sends it; the hold compares it with what was sent to see a tool's change. */
export function sentFor(platform: AdAccountPlatform, sendNames: boolean, c: { email: string; first_name: string | null; last_name: string | null }): Record<string, string> {
  const sent: Record<string, string> = { em: hashEmail(platform, c.email) };
  if (platform === "linkedin" && sendNames) {
    const first = linkedInName(c.first_name);
    const last = linkedInName(c.last_name);
    if (first) sent.firstName = first;
    if (last) sent.lastName = last;
  }
  return sent;
}

const COUNTRY_CODES: Readonly<Record<string, string>> = {
  austria: "AT", belgium: "BE", bulgaria: "BG", croatia: "HR", cyprus: "CY", czechia: "CZ", "czech republic": "CZ", denmark: "DK",
  estonia: "EE", finland: "FI", france: "FR", germany: "DE", greece: "GR", hungary: "HU", ireland: "IE", italy: "IT", latvia: "LV",
  lithuania: "LT", luxembourg: "LU", malta: "MT", netherlands: "NL", "the netherlands": "NL", poland: "PL", portugal: "PT", romania: "RO",
  slovakia: "SK", slovenia: "SI", spain: "ES", sweden: "SE", iceland: "IS", liechtenstein: "LI", norway: "NO", "united kingdom": "GB",
  "great britain": "GB", england: "GB", scotland: "GB", wales: "GB", "northern ireland": "GB", switzerland: "CH",
  "united states": "US", usa: "US", "south africa": "ZA", canada: "CA", australia: "AU",
};

export function regionOf(country: string | null | undefined): string | null {
  const c = (country ?? "").trim().toLowerCase();
  if (/^[a-z]{2}$/.test(c)) return c === "uk" ? "GB" : c === "el" ? "GR" : c.toUpperCase();
  return COUNTRY_CODES[c] ?? null;
}

export const sameSent = (a: Record<string, string>, b: Record<string, string>): boolean => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
