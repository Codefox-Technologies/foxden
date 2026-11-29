import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { z } from "zod/v3";
import { normaliseCallerNumber } from "@/lib/calls/normalise";
import { inCountry } from "./rule-words";

/**
 * Plan 03 P1: a number typed into the dial pad, made one Cape can dial. The same reading as stage 2a's caller
 * numbers (`lib/calls/normalise.ts`: separators people type, `00` as `+`, a written trunk 0 after the country
 * code) with the tenant's home country (0100, Settings → Calling; South Africa unless an admin picks another, `00` §4,
 * D4): in South Africa a national `0` + nine digits is +27, exactly as before; elsewhere a national number is read by
 * that country's numbering plan. A national number is never read as anywhere else, and a number abroad must be typed
 * in full international form.
 *
 * `kind` labels the line for the agent (and, later, the SA rate it is billed at): a mobile, a landline, or
 * `other` — VoIP (087), toll-free, shared-cost — where the numbering plan says it is neither. Server-side only:
 * the full numbering metadata never ships to the console.
 */
export type DialNumber =
  | { ok: true; e164: string; country: string | null; kind: "mobile" | "landline" | "other" | "unknown"; display: string }
  | { ok: false; reason: "empty" | "not_a_number" };

/** `home`: the tenant's home country (`homeCountryOf`), the country a number with no country code is read in. */
export function normaliseDialled(typed: string, home = "ZA"): DialNumber {
  if (!typed.trim()) return { ok: false, reason: "empty" };
  // South Africa keeps the caller-number reading it has had since plan 02 P0; any other home country, its own numbering plan.
  const n = normaliseCallerNumber(typed, home === "ZA" ? "+27" : null);
  let e164 = n.numberClass === "presented" ? n.e164 : null;
  if (!e164 && n.numberClass === "unrecognised" && home !== "ZA") {
    const national = parsePhoneNumberFromString(typed.trim(), home as never);
    if (national?.isValid()) e164 = national.number;
  }
  if (!e164) return { ok: false, reason: "not_a_number" };
  const parsed = parsePhoneNumberFromString(e164);
  if (!parsed?.isValid()) return { ok: false, reason: "not_a_number" };
  const type = parsed.getType();
  const kind = type === "MOBILE" ? "mobile" : type === "FIXED_LINE" ? "landline" : type === undefined || type === "FIXED_LINE_OR_MOBILE" ? "unknown" : "other";
  return { ok: true, e164: parsed.number, country: parsed.country ?? null, kind, display: parsed.formatInternational() };
}

/** The words for a typed number Cape can't read as one it dials, wherever an admin types one, naming the home country. */
export const numberRefusal = (home = "ZA") => `That isn’t a number we can dial. Type it with its country code, or as a number in ${inCountry(home)}.`;

/**
 * Settings → Do not call read a number as the dial pad does, and Transfers with
 * a pattern of its own and other words. Both now take this one field: what the admin typed, read as the dial pad reads
 * it (`normaliseDialled`, in the tenant's home country), kept as its E.164, or refused in `numberRefusal`'s words.
 */
export const typedNumberIn = (home: string) => z.string().trim().max(40, numberRefusal(home)).transform((typed, ctx) => {
  const n = normaliseDialled(typed, home);
  if (n.ok) return n.e164;
  ctx.addIssue({ code: "custom", message: numberRefusal(home) });
  return z.NEVER;
});
/** The field as South Africa reads it: the shape the MCP tools describe. The routes parse with the tenant's (`typedNumberIn`). */
export const typedNumber = typedNumberIn("ZA");

/** The country an E.164 belongs to, or null where the numbering plan cannot say. */
export function countryOf(e164: string): string | null {
  return parsePhoneNumberFromString(e164)?.country ?? null;
}

/**
 * 0081: what calling a number costs by kind, as the numbering plan says — `premium` (premium-rate: the callee is paid per
 * minute; the UK's 084/087/09, South Africa's 090), `special` (special-rate: shared-cost, universal access, personal,
 * pager and voicemail numbers — South Africa's 0860 and 0861, the UK's 070), or `ordinary` (mobile, landline, toll-free,
 * VoIP, or a type the plan cannot tell). Premium-rate numbers are never called; special-rate ones only where Settings →
 * Calling allows them (`lib/outbound/admission.ts`, rule 1).
 */
export function rateClassOf(e164: string): "premium" | "special" | "ordinary" {
  const type = parsePhoneNumberFromString(e164)?.getType();
  if (type === "PREMIUM_RATE") return "premium";
  return type === "SHARED_COST" || type === "UAN" || type === "PERSONAL_NUMBER" || type === "PAGER" || type === "VOICEMAIL" ? "special" : "ordinary";
}
