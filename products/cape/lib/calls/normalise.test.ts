import { describe, expect, it } from "vitest";
import { normaliseCallerNumber } from "./normalise";

const SA_LINE = "+27215550100";
const US_LINE = "+14125550123";
const UK_LINE = "+442079460000";

describe("the caller's number, normalised before it is classified (plan 02 P0; 03 §1.8, 04 §4.1)", () => {
  it("keeps an E.164 number as it is", () => {
    expect(normaliseCallerNumber("+27825550123", SA_LINE)).toEqual({ numberClass: "presented", e164: "+27825550123" });
    expect(normaliseCallerNumber("+14125550123", US_LINE)).toEqual({ numberClass: "presented", e164: "+14125550123" });
  });

  it("trims, and drops the spaces, dashes, dots and brackets people type", () => {
    expect(normaliseCallerNumber("  +27 82 555-0123 ", SA_LINE)).toEqual({ numberClass: "presented", e164: "+27825550123" });
    expect(normaliseCallerNumber("+1 (412) 555.0123", US_LINE)).toEqual({ numberClass: "presented", e164: "+14125550123" });
  });

  it("reads the 00 international prefix as +", () => {
    expect(normaliseCallerNumber("0027825550123", SA_LINE)).toEqual({ numberClass: "presented", e164: "+27825550123" });
    expect(normaliseCallerNumber("0014125550123", SA_LINE)).toEqual({ numberClass: "presented", e164: "+14125550123" });
  });

  it("an SA national number (0 + nine digits) becomes +27 on a +27 line — no longer filed as withheld", () => {
    expect(normaliseCallerNumber("0215550124", SA_LINE)).toEqual({ numberClass: "presented", e164: "+27215550124" });
    expect(normaliseCallerNumber("082 555 0123", SA_LINE)).toEqual({ numberClass: "presented", e164: "+27825550123" });
  });

  it("does not guess a country for a national number that is not valid in the line's own country, or with no line", () => {
    expect(normaliseCallerNumber("0215550124", US_LINE)).toEqual({ numberClass: "unrecognised" });
    expect(normaliseCallerNumber("0215550124", null)).toEqual({ numberClass: "unrecognised" });
    expect(normaliseCallerNumber("4125550123", null)).toEqual({ numberClass: "unrecognised" });
    expect(normaliseCallerNumber("12345", US_LINE)).toEqual({ numberClass: "unrecognised" });
  });

  it("the robustness sweep: a national number on a line outside South Africa takes that line's country, as SA's do on a +27 line", () => {
    expect(normaliseCallerNumber("(412) 555-0123", US_LINE)).toEqual({ numberClass: "presented", e164: "+14125550123" });
    expect(normaliseCallerNumber("1 412 555 0123", US_LINE)).toEqual({ numberClass: "presented", e164: "+14125550123" });
    expect(normaliseCallerNumber("020 7946 0018", UK_LINE)).toEqual({ numberClass: "presented", e164: "+442079460018" });
    expect(normaliseCallerNumber("07911 123456", UK_LINE)).toEqual({ numberClass: "presented", e164: "+447911123456" });
    // Ofcom's drama range is no one's number.
    expect(normaliseCallerNumber("07700 900123", UK_LINE)).toEqual({ numberClass: "unrecognised" });
    // A valid SA national number on a UK line is still not South African: it is not a valid UK number either.
    expect(normaliseCallerNumber("0825550123", UK_LINE)).toEqual({ numberClass: "unrecognised" });
  });

  it("refuses an SA national number of the wrong length", () => {
    expect(normaliseCallerNumber("021555012", SA_LINE)).toEqual({ numberClass: "unrecognised" });
    expect(normaliseCallerNumber("02155501245", SA_LINE)).toEqual({ numberClass: "unrecognised" });
  });

  it("a hidden number is withheld: empty, anonymous, private and the like", () => {
    for (const from of [null, undefined, "", "   ", "anonymous", "Anonymous", "private", "PRIVATE", "restricted", "unknown", "unavailable", "withheld", "blocked"])
      expect(normaliseCallerNumber(from, SA_LINE)).toEqual({ numberClass: "withheld" });
  });

  it("Twilio's stand-ins for a hidden number are withheld, not a call from Lesotho", () => {
    for (const from of ["+266696687", "+86282452253", "+7378742833", "+2562533"])
      expect(normaliseCallerNumber(from, SA_LINE)).toEqual({ numberClass: "withheld" });
  });

  it("reads the number out of a sip: or tel: URI, and a hidden one in it is still withheld", () => {
    expect(normaliseCallerNumber("sip:+27825550123@sip.telnyx.com", SA_LINE)).toEqual({ numberClass: "presented", e164: "+27825550123" });
    expect(normaliseCallerNumber("sips:0825550123@pbx.example;user=phone", SA_LINE)).toEqual({ numberClass: "presented", e164: "+27825550123" });
    expect(normaliseCallerNumber("tel:+14125550123", US_LINE)).toEqual({ numberClass: "presented", e164: "+14125550123" });
    expect(normaliseCallerNumber("sip:anonymous@anonymous.invalid", SA_LINE)).toEqual({ numberClass: "withheld" });
    expect(normaliseCallerNumber("sip:agent-7@cape.example", SA_LINE)).toEqual({ numberClass: "unrecognised" });
  });

  it("anything else that is not a phone number is unrecognised, never presented", () => {
    for (const from of ["+2712", "12345", "27825550123", "+0825550123", "+2782555012345678", "client:agent", "+27 82 abc 0123", "++27825550123"])
      expect(normaliseCallerNumber(from, SA_LINE)).toEqual({ numberClass: "unrecognised" });
  });
  it("review 2a M2: a trunk 0 written after the country code is dropped — never a wrong-looking +270…", () => {
    expect(normaliseCallerNumber("+27 (0) 82 555 0123", SA_LINE)).toEqual({ numberClass: "presented", e164: "+27825550123" });
    expect(normaliseCallerNumber("+27082 555 0123", SA_LINE)).toEqual({ numberClass: "presented", e164: "+27825550123" });
    expect(normaliseCallerNumber("+44 (0)20 7946 0018", SA_LINE)).toEqual({ numberClass: "presented", e164: "+442079460018" });
  });

  it("review 2a M2: a hidden word behind a + is still withheld", () => {
    expect(normaliseCallerNumber("+anonymous", SA_LINE)).toEqual({ numberClass: "withheld" });
    expect(normaliseCallerNumber("+Private", SA_LINE)).toEqual({ numberClass: "withheld" });
  });
});
