import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { z } from "zod/v3";
import { normaliseCallerNumber } from "@/lib/calls/normalise";
import { inCountry } from "./rule-words";

/**
 * A national number is read in the tenant's home country only, never guessed as anywhere else. Server-side only: the
 * full numbering metadata never ships to the console.
 */
export type DialNumber =
  | { ok: true; e164: string; country: string | null; kind: "mobile" | "landline" | "other" | "unknown"; display: string }
  | { ok: false; reason: "empty" | "not_a_number" };

export function normaliseDialled(typed: string, home = "ZA"): DialNumber {
  if (!typed.trim()) return { ok: false, reason: "empty" };
  // South Africa keeps its own caller-number reading; any other home country, its own numbering plan.
  const n = normaliseCallerNumber(typed, home === "ZA" ? "+27" : null);
  let e164 = n.numberClass === "presented" ? n.e164 : null;
  if (!e164 && n.numberClass === "unrecognised" && home !== "ZA") {
    const national = parsePhoneNumberFromString(typed.trim(), home as never);
    if (national?.isValid()) e164 = national.number;
  }
  // A number abroad written with its country code and no plus. Only where the home reading found no number, and only
  // from 11 digits up: a national number missing a digit is shorter.
  if (!e164 && n.numberClass === "unrecognised" && /^[1-9]/.test(typed.trim())) {
    const digits = typed.replace(/\D/g, "");
    const abroad = digits.length >= 11 && /^[\d\s().-]+$/.test(typed.trim()) ? parsePhoneNumberFromString(`+${digits}`) : undefined;
    if (abroad?.isValid() && abroad.country) e164 = abroad.number;
  }
  if (!e164) return { ok: false, reason: "not_a_number" };
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed?.isValid()) return { ok: false, reason: "not_a_number" };
  const type = parsed.getType();
  const kind = type === "MOBILE" ? "mobile" : type === "FIXED_LINE" ? "landline" : type === undefined || type === "FIXED_LINE_OR_MOBILE" ? "unknown" : "other";
  return { ok: true, e164: parsed.number, country: parsed.country ?? null, kind, display: parsed.formatInternational() };
}

export const numberRefusal = (home = "ZA") => `That isn’t a number we can dial. Type it with its country code, or as a number in ${inCountry(home)}.`;

export const typedNumberIn = (home: string) => z.string().trim().max(40, numberRefusal(home)).transform((typed, ctx) => {
  const n = normaliseDialled(typed, home);
  if (n.ok) return n.e164;
  ctx.addIssue({ code: "custom", message: numberRefusal(home) });
  return z.NEVER;
});

/** The country an E.164 belongs to, or null where the numbering plan cannot say. */
export function countryOf(e164: string): string | null {
  return parsePhoneNumberFromString(e164)?.country ?? null;
}

/** Premium-rate numbers are never called; special-rate ones only where Settings → Calling allows them. */
export function rateClassOf(e164: string): "premium" | "special" | "ordinary" {
  const type = parsePhoneNumberFromString(e164)?.getType();
  if (type === "PREMIUM_RATE") return "premium";
  // The UK's 03 numbers are priced as a call to a landline, but the plan files them under universal access.
  if (type === "UAN" && e164.startsWith("+443")) return "ordinary";
  return type === "SHARED_COST" || type === "UAN" || type === "PERSONAL_NUMBER" || type === "PAGER" || type === "VOICEMAIL" ? "special" : "ordinary";
}
