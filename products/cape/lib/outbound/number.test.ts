import { describe, expect, it } from "vitest";
import { normaliseDialled, rateClassOf } from "./number";

/** Plan 03 P1: what an agent types into the dial pad, made a number Cape can dial (outbound countries default ZA). */
describe("normaliseDialled — SA forms", () => {
  it.each([
    ["0821234567", "+27821234567"],
    ["082 123 4567", "+27821234567"],
    ["082-123-4567", "+27821234567"],
    ["(082) 123 4567", "+27821234567"],
    ["+27821234567", "+27821234567"],
    ["+27 82 123 4567", "+27821234567"],
    ["+27 (0) 82 123 4567", "+27821234567"],
    ["0027821234567", "+27821234567"],
    ["00 27 82 123 4567", "+27821234567"],
    ["021 555 0100", "+27215550100"],
  ])("%s → %s", (typed, e164) => {
    expect(normaliseDialled(typed)).toMatchObject({ ok: true, e164, country: "ZA" });
  });

  it("labels a mobile and a landline, and shows the number as people read it", () => {
    expect(normaliseDialled("0821234567")).toEqual({ ok: true, e164: "+27821234567", country: "ZA", kind: "mobile", display: "+27 82 123 4567" });
    expect(normaliseDialled("0215550100")).toMatchObject({ kind: "landline", display: "+27 21 555 0100" });
    expect(normaliseDialled("0871234567")).toMatchObject({ kind: "other" }); // 087: VoIP, neither
  });

  it("takes a foreign number only in full international form", () => {
    expect(normaliseDialled("+1 412 555 0123")).toMatchObject({ ok: true, e164: "+14125550123", country: "US" });
    // A national number without a country code is read as South African, never guessed otherwise.
    expect(normaliseDialled("4125550123")).toEqual({ ok: false, reason: "not_a_number" });
  });

  // 0081: what calling a number costs by its kind — premium-rate never, special-rate only where Settings → Calling allows.
  it.each([
    ["+27900123456", "premium"], ["+448441234567", "premium"], ["+448712345678", "premium"], ["+449012345678", "premium"],
    ["+27860123456", "special"], ["+27861123456", "special"], ["+447012345678", "special"],
    ["+27821234567", "ordinary"], ["+27215550100", "ordinary"], ["+27871234567", "ordinary"], ["+27800123456", "ordinary"],
    ["+447400123456", "ordinary"], ["+442071234567", "ordinary"], ["+14155550123", "ordinary"],
  ])("rateClassOf(%s) is %s", (e164, rateClass) => {
    expect(rateClassOf(e164)).toBe(rateClass);
  });

  it("refuses what is not a dialable number", () => {
    expect(normaliseDialled("")).toEqual({ ok: false, reason: "empty" });
    expect(normaliseDialled("   ")).toEqual({ ok: false, reason: "empty" });
    expect(normaliseDialled("hello")).toEqual({ ok: false, reason: "not_a_number" });
    expect(normaliseDialled("082123")).toEqual({ ok: false, reason: "not_a_number" });
    expect(normaliseDialled("+2782123456789012")).toEqual({ ok: false, reason: "not_a_number" });
    expect(normaliseDialled("anonymous")).toEqual({ ok: false, reason: "not_a_number" });
  });
});

/** 0100: a number without its country code is read in the tenant's home country, by that country's numbering plan. */
describe("normaliseDialled: another home country", () => {
  it("reads a national number in the home country", () => {
    expect(normaliseDialled("020 7946 0018", "GB")).toMatchObject({ ok: true, e164: "+442079460018", country: "GB", kind: "landline" });
    expect(normaliseDialled("07400 123456", "GB")).toMatchObject({ ok: true, e164: "+447400123456", country: "GB", kind: "mobile" });
    expect(normaliseDialled("(412) 555-0123", "US")).toMatchObject({ ok: true, e164: "+14125550123", country: "US" });
    expect(normaliseDialled("0712 345678", "KE")).toMatchObject({ ok: true, e164: "+254712345678", country: "KE", kind: "mobile" });
  });
  it("never reads a national number as South African there, and still reads an international one anywhere", () => {
    expect(normaliseDialled("0821234567", "GB")).toEqual({ ok: false, reason: "not_a_number" });
    expect(normaliseDialled("+27 82 123 4567", "GB")).toMatchObject({ ok: true, e164: "+27821234567", country: "ZA" });
    expect(normaliseDialled("0027821234567", "US")).toMatchObject({ ok: true, e164: "+27821234567" });
    expect(normaliseDialled("anonymous", "GB")).toEqual({ ok: false, reason: "not_a_number" });
    expect(normaliseDialled("", "GB")).toEqual({ ok: false, reason: "empty" });
  });
  it("South Africa, the default, reads as it always has", () => {
    expect(normaliseDialled("0821234567", "ZA")).toEqual(normaliseDialled("0821234567"));
    expect(normaliseDialled("02079460018", "ZA")).toEqual({ ok: false, reason: "not_a_number" });
  });
});
