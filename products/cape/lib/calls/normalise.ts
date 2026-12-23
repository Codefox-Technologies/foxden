import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { isE164 } from "@/lib/routing/e164";

/**
 * The caller's `From`, made comparable before it is classified. `presented`: a number we can call back; a national number is read in
 * the country of the line it called. `withheld`: nothing, or one of the stand-ins providers send for a hidden number.
 * `unrecognised`: something else, never guessed at.
 */
export type CallerNumber = { numberClass: "presented"; e164: string } | { numberClass: "withheld" } | { numberClass: "unrecognised" };

const HIDDEN_WORDS = new Set(["anonymous", "private", "restricted", "unknown", "unavailable", "withheld", "blocked"]);
/**
 * Twilio's documented stand-ins for a hidden caller ID (Anonymous, Unknown, Restricted, Blocked). Valid-looking
 * E.164: +266 is Lesotho.
 */
const TWILIO_HIDDEN = new Set(["+266696687", "+86282452253", "+7378742833", "+2562533"]);

export function normaliseCallerNumber(from: string | null | undefined, lineE164: string | null): CallerNumber {
  let value = (from ?? "").trim();
  const uri = /^(?:sips?|tel):([^@;]*)/i.exec(value);
  if (uri) value = uri[1].trim();
  if (!value || HIDDEN_WORDS.has(value.replace(/^\+/, "").toLowerCase())) return { numberClass: "withheld" };
  // The national trunk 0 people write after a country code, "+27 (0) 82…" / "+44 (0)20…", is not part of the number.
  value = value.replace(/^(\+[1-9]\d{0,2})\s*\(0\)/, "$1").replace(/[\s().-]/g, "");
  // …nor is it in an SA number written "+27082…": no SA number starts with 0 after the country code.
  if (/^\+270[1-9]/.test(value)) value = `+27${value.slice(4)}`;
  if (value.startsWith("00")) value = `+${value.slice(2)}`;
  else if (/^0[1-9]\d{8}$/.test(value) && lineE164?.startsWith("+27")) value = `+27${value.slice(1)}`;
  else if (/^\d{4,15}$/.test(value) && lineE164 && !lineE164.startsWith("+27")) value = inLineCountry(value, lineE164) ?? value;
  if (TWILIO_HIDDEN.has(value)) return { numberClass: "withheld" };
  if (!isE164(value)) return { numberClass: "unrecognised" };
  return { numberClass: "presented", e164: value };
}

/** Null when the line's numbering plan does not say the number is valid there. South Africa keeps its own rule above. */
function inLineCountry(national: string, lineE164: string): string | null {
  const country = parsePhoneNumberFromString(lineE164)?.country;
  const parsed = country ? parsePhoneNumberFromString(national, country) : undefined;
  return parsed?.isValid() ? parsed.number : null;
}
