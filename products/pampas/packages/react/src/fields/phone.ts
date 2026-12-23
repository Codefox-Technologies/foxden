"use client";
import type { CountryCode } from "libphonenumber-js";

export interface ParsedPhone { e164: string; country: string }

// libphonenumber's metadata is ~30 KB gzip, too heavy for the renderer's entry bundle, so it must stay a dynamic
// import, on the first blur of a phone field. The `/min` metadata set trades exotic number coverage for size.
export async function parsePhone(raw: string, region?: string): Promise<ParsedPhone | null> {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const { parsePhoneNumberFromString } = await import("libphonenumber-js/min");
    const defaultCountry = region && /^[A-Za-z]{2}$/.test(region) ? (region.toUpperCase() as CountryCode) : undefined;
    const parsed = parsePhoneNumberFromString(trimmed, defaultCountry);
    if (parsed && parsed.isValid()) return { e164: parsed.number, country: parsed.country ?? "" };
  } catch { /* metadata failed to load, or an unparseable number — leave the raw value be */ }
  return null;
}

// The country subtag of a BCP-47 locale ("en-US" -> "US"), used as the default
// region so a respondent can type a national-format number without the +code.
export function regionFromLocale(locale: string | undefined): string | undefined {
  const part = locale?.split("-")[1];
  return part && /^[A-Za-z]{2}$/.test(part) ? part.toUpperCase() : undefined;
}
