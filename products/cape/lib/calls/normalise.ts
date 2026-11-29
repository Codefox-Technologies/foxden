import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { isE164 } from "@/lib/routing/e164";

/**
 * The caller's `From`, made comparable before it is classified (plan 02 P0;
 * `03` §1.8, `04` §4.1 "SA trunk 0 → +27"; `02` PD-3: the class is a derived,
 * non-personal fact). Before this, anything that was not already E.164 was
 * filed as withheld, so a national-format `0215550124` read as a hidden number.
 *
 *  - `presented`: a number we can call back and look up — E.164 after trimming
 *    the separators people type, reading `00` as `+`, and a national number in
 *    the country of the line it called: on a +27 line an SA national `0` + nine
 *    digits as `+27`; on any other line (the robustness sweep, 0080 — Cape is not
 *    only installed in South Africa) a number the numbering plan of the line's
 *    own country says is valid, `02079460018` on a +44 line as `+442079460018`;
 *  - `withheld`: the caller hid it — nothing at all, or one of the words and
 *    stand-ins providers send for a hidden number;
 *  - `unrecognised`: something else. Never presented, never guessed at: a
 *    national number with no line, or one that is not a valid number in the
 *    line's country, says nothing about its country.
 */
export type CallerNumber = { numberClass: "presented"; e164: string } | { numberClass: "withheld" } | { numberClass: "unrecognised" };

const HIDDEN_WORDS = new Set(["anonymous", "private", "restricted", "unknown", "unavailable", "withheld", "blocked"]);
/** Twilio's documented stand-ins for a hidden caller ID (Anonymous, Unknown, Restricted, Blocked). Valid-looking E.164 — +266 is Lesotho. */
const TWILIO_HIDDEN = new Set(["+266696687", "+86282452253", "+7378742833", "+2562533"]);

export function normaliseCallerNumber(from: string | null | undefined, lineE164: string | null): CallerNumber {
  let value = (from ?? "").trim();
  // A SIP or tel URI carries the number as its user part.
  const uri = /^(?:sips?|tel):([^@;]*)/i.exec(value);
  if (uri) value = uri[1].trim();
  if (!value || HIDDEN_WORDS.has(value.replace(/^\+/, "").toLowerCase())) return { numberClass: "withheld" };
  // Review 2a M2: the national trunk 0 people write after a country code, "+27 (0) 82…" / "+44 (0)20…", is not part of the number.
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

/**
 * A national number on a line outside South Africa, in the line's own country, when its numbering plan says the number
 * is valid there; else null. (South Africa keeps its own rule above, unchanged since plan 02 P0.)
 */
function inLineCountry(national: string, lineE164: string): string | null {
  const country = parsePhoneNumberFromString(lineE164)?.country;
  const parsed = country ? parsePhoneNumberFromString(national, country) : undefined;
  return parsed?.isValid() ? parsed.number : null;
}
