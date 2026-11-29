import { describe, expect, it } from "vitest";
import { PHONE_REGIONS } from "@/config/env";
import { pickerRegions, regionName } from "@/common/phone-regions";
import {
  companyAcronym,
  normalizeCompanyName,
  normalizeEmail,
  normalizePhone,
} from "./normalize";

describe("normalizeEmail", () => {
  it("lowercases and trims", () => {
    expect(normalizeEmail("  Omar.Rahman@Meridian.AE ")).toBe("omar.rahman@meridian.ae");
  });
  it("rejects invalid emails", () => {
    expect(normalizeEmail("not-an-email")).toBeNull();
    expect(normalizeEmail("")).toBeNull();
    expect(normalizeEmail(null)).toBeNull();
  });
});

describe("normalizePhone", () => {
  it("converts UAE national format to E.164", () => {
    expect(normalizePhone("050 123 4567")).toBe("+971501234567");
    expect(normalizePhone("04-123-4567")).toBe("+97141234567");
  });
  it("keeps international numbers", () => {
    expect(normalizePhone("+971 50 123 4567")).toBe("+971501234567");
    expect(normalizePhone("+1 415 555 0132")).toBe("+14155550132");
  });
  it("handles 00 international prefix", () => {
    expect(normalizePhone("00971501234567")).toBe("+971501234567");
  });
  it("rejects garbage", () => {
    expect(normalizePhone("abc")).toBeNull();
    expect(normalizePhone("12")).toBeNull();
    expect(normalizePhone(null)).toBeNull();
  });
});

describe("normalizeCompanyName", () => {
  it("strips legal suffixes and punctuation", () => {
    expect(normalizeCompanyName("Meridian Trading LLC")).toBe("meridian trading");
    expect(normalizeCompanyName("MERIDIAN-TRADING, Llc.")).toBe("meridian trading");
  });
  it("matches across variants", () => {
    expect(normalizeCompanyName("Falcon Logistics FZCO")).toBe(
      normalizeCompanyName("falcon logistics"),
    );
  });

  // Every company registered in South Africa is "(Pty) Ltd". Without `pty` in
  // the suffix list the two spellings of one customer normalized differently,
  // so none of the four duplicate-detection layers could ever match them.
  it("treats (Pty) Ltd as the legal form it is", () => {
    expect(normalizeCompanyName("Fairview Promotions (Pty) Ltd")).toBe("fairview promotions");
    expect(normalizeCompanyName("Fairview Promotions (Pty) Ltd")).toBe(
      normalizeCompanyName("Fairview Promotions"),
    );
    expect(normalizeCompanyName("Acme Pty Ltd")).toBe(normalizeCompanyName("Acme Ltd"));
  });

  // The regression that motivated the rewrite: the suffixes were stripped
  // anywhere in the string, and the short ones are also ordinary words. Two
  // unrelated companies collapsed onto one key, which is a silent merge.
  it("only strips a suffix at the end, where a legal form actually appears", () => {
    expect(normalizeCompanyName("SA Metals")).toBe("sa metals");
    expect(normalizeCompanyName("SA Metals")).not.toBe(normalizeCompanyName("Metals"));
    expect(normalizeCompanyName("Spa Retreats Ltd")).toBe("spa retreats");
    expect(normalizeCompanyName("Sas Institute")).toBe("sas institute");
    // ...while a trailing one still comes off.
    expect(normalizeCompanyName("Standard Bank SA")).toBe("standard bank");
  });

  it("reads a dotted legal form as one token", () => {
    expect(normalizeCompanyName("Renault S.A.")).toBe("renault");
    expect(normalizeCompanyName("Widgets B.V.")).toBe("widgets");
  });

  // A name that is nothing but a legal form keeps it, rather than normalizing
  // to null and losing the company its dedup key altogether.
  it("never strips the last significant word", () => {
    expect(normalizeCompanyName("Ltd")).toBe("ltd");
    expect(normalizeCompanyName("Trust")).toBe("trust");
  });
});

describe("companyAcronym", () => {
  it("takes initials of significant words, dropping stopwords", () => {
    expect(companyAcronym("First National Bank")).toBe("fnb");
    expect(companyAcronym("International Business Machines")).toBe("ibm");
    expect(companyAcronym("New Northwind Assurance Company")).toBe("nnac");
    expect(companyAcronym("Bank of America")).toBe("ba"); // "of" dropped
  });
  it("strips legal suffixes before taking initials", () => {
    expect(companyAcronym("First National Bank LLC")).toBe("fnb");
  });
  it("returns null for a single significant word", () => {
    expect(companyAcronym("Larkspur")).toBeNull();
    expect(companyAcronym("The Company")).toBeNull(); // only one significant word
    expect(companyAcronym("")).toBeNull();
    expect(companyAcronym(null)).toBeNull();
  });
  it("an acronym can equal the normalized form of the other side", () => {
    // The matcher uses this: "fnb" (acronym) === normalizeCompanyName("FNB").
    expect(companyAcronym("First National Bank")).toBe(normalizeCompanyName("FNB"));
  });
});

// The smoke test: a business in Ireland, Germany or Australia could
// not pick its own country. Each added region reads its own local numbers, in
// both ways people write them, and its picker line names the country.
describe("the regions added on 28 Oct", () => {
  it.each([
    ["IE", "087 123 4567", "+353871234567"],
    ["DE", "030 1234567", "+49301234567"],
    ["DE", "0151 23456789", "+4915123456789"],
    ["AU", "0412 345 678", "+61412345678"],
    ["CA", "(416) 555-0132", "+14165550132"],
    ["NL", "06 12345678", "+31612345678"],
    ["BE", "0470 12 34 56", "+32470123456"],
    ["ES", "612 345 678", "+34612345678"],
    ["PT", "912 345 678", "+351912345678"],
    ["SA", "050 123 4567", "+966501234567"],
    ["QA", "3312 3456", "+97433123456"],
    ["MA", "0612 345678", "+212612345678"],
    ["DZ", "0551 23 45 67", "+213551234567"],
    ["TN", "20 123 456", "+21620123456"],
  ] as const)("%s reads %s as %s", (code, local, e164) => {
    expect(normalizePhone(local, PHONE_REGIONS[code])).toBe(e164);
    expect(normalizePhone(e164, PHONE_REGIONS[code])).toBe(e164);
  });

  // Italy keeps the "0" after +39, so a trunk rule that drops it read every
  // Rome number as somebody else's. `keepsTrunkZero` says so as data.
  it("keeps Italy's leading 0 after +39 and reads its mobiles", () => {
    const IT = PHONE_REGIONS.IT;
    expect(normalizePhone("06 1234 5678", IT)).toBe("+390612345678");
    expect(normalizePhone("+39 06 1234 5678", IT)).toBe("+390612345678");
    expect(normalizePhone("0039 06 1234 5678", IT)).toBe("+390612345678");
    expect(normalizePhone("347 123 4567", IT)).toBe("+393471234567");
    expect(normalizePhone("+39 347 123 4567", IT)).toBe("+393471234567");
    // Any other region still drops its trunk "0", or refuses a bare one.
    expect(normalizePhone("0612345678", PHONE_REGIONS.GB)).toBe("+44612345678");
    expect(normalizePhone("0612345678", PHONE_REGIONS.TN)).toBeNull();
  });

  it("names each country in the picker, none first", () => {
    expect(regionName("GB")).toBe("United Kingdom (GB)");
    expect(regionName("DZ")).toBe("Algeria (DZ)");
    const order = pickerRegions(Object.keys(PHONE_REGIONS));
    expect(order[0]).toBe("NONE");
    expect(order.indexOf("DZ")).toBeLessThan(order.indexOf("ZA"));
  });
});

describe("normalizePhone across regions", () => {
  // The bug this parameter exists for. Every one of these was a well-formed
  // E.164 number that no incoming +27 call would ever match, and that
  // click-to-call would have actually dialled.
  it("no longer reads a South African number as an Emirati one", () => {
    expect(normalizePhone("082 123 4567", PHONE_REGIONS.ZA)).toBe("+27821234567");
    expect(normalizePhone("011 123 4567", PHONE_REGIONS.ZA)).toBe("+27111234567");
    expect(normalizePhone("021 555 0100", PHONE_REGIONS.ZA)).toBe("+27215550100");
    // ...which is what the UAE default did with the same input.
    expect(normalizePhone("082 123 4567", PHONE_REGIONS.AE)).toBe("+971821234567");
  });

  // AE is the vitest config's fixture (Codefox's region), no longer the product's default.
  it("keeps the UAE behaviour byte for byte on an AE instance", () => {
    expect(normalizePhone("050 123 4567")).toBe("+971501234567");
    expect(normalizePhone("04 123 4567")).toBe("+97141234567");
    expect(normalizePhone("+971 50 123 4567")).toBe("+971501234567");
    expect(normalizePhone("00971501234567")).toBe("+971501234567");
  });

  it("leaves an already-international number alone whatever the region", () => {
    for (const region of [PHONE_REGIONS.AE, PHONE_REGIONS.ZA, PHONE_REGIONS.NONE]) {
      expect(normalizePhone("+27 82 123 4567", region)).toBe("+27821234567");
      expect(normalizePhone("0027821234567", region)).toBe("+27821234567");
    }
  });

  it("declines to guess under NONE rather than answering confidently wrong", () => {
    expect(normalizePhone("082 123 4567", PHONE_REGIONS.NONE)).toBeNull();
    expect(normalizePhone("050 123 4567", PHONE_REGIONS.NONE)).toBeNull();
    // An international number still resolves — NONE turns off the guess, not
    // the parser.
    expect(normalizePhone("+27821234567", PHONE_REGIONS.NONE)).toBe("+27821234567");
  });

  it("does not expand a national number of the wrong length for its region", () => {
    // 10 digits is South African, not Emirati-with-a-trunk-zero of length 11.
    expect(normalizePhone("08212345678", PHONE_REGIONS.ZA)).toBeNull();
    expect(normalizePhone("082 123 456", PHONE_REGIONS.ZA)).toBeNull();
  });

  // A trunk prefix is not a country code. Reading "082…" as "+082…" is the
  // shape of the original bug, one layer down.
  it("never treats a leading zero as the start of a country code", () => {
    expect(normalizePhone("0123456789012", PHONE_REGIONS.NONE)).toBeNull();
    expect(normalizePhone("0123456789012", PHONE_REGIONS.ZA)).toBeNull();
  });

  it("normalizes the same person to one key however they were typed", () => {
    const written = ["082 123 4567", "+27 82 123 4567", "0027 82 123 4567", "082-123-4567"];
    const keys = new Set(written.map((w) => normalizePhone(w, PHONE_REGIONS.ZA)));
    expect(keys).toEqual(new Set(["+27821234567"]));
  });

  // Without its trunk "0" a local number used to be read as international and
  // just gain a "+": Belize, Korea and Morocco below. Each was a well-formed
  // key that matched no call, and the number click-to-call dialled.
  it("reads a number without its trunk prefix as the region's own", () => {
    expect(normalizePhone("50 123 4567", PHONE_REGIONS.AE)).toBe("+971501234567");
    expect(normalizePhone("050 123 4567", PHONE_REGIONS.AE)).toBe("+971501234567");
    expect(normalizePhone("82 123 4567", PHONE_REGIONS.ZA)).toBe("+27821234567");
    expect(normalizePhone("(212) 555-0132", PHONE_REGIONS.US)).toBe("+12125550132");
  });

  it("still reads an international number that only lacks its + as international", () => {
    // Eleven digits is no UAE length, so this is not a local number.
    expect(normalizePhone("27821234567", PHONE_REGIONS.AE)).toBe("+27821234567");
    expect(normalizePhone("+1 212 555 0132", PHONE_REGIONS.US)).toBe("+12125550132");
    // The North American "1" is the country code as well as the long-distance
    // prefix, so the international reading is the right one.
    expect(normalizePhone("1 212 555 0132", PHONE_REGIONS.US)).toBe("+12125550132");
  });

  // "011" is how North America dials abroad. Read everywhere, it would also
  // swallow Johannesburg: "011 123 4567" in South Africa, with its trunk "0".
  it("reads North America's international prefix on a US instance only", () => {
    expect(normalizePhone("011 44 20 7946 0958", PHONE_REGIONS.US)).toBe("+442079460958");
    expect(normalizePhone("011 123 4567", PHONE_REGIONS.ZA)).toBe("+27111234567");
  });

  it("changes nothing under NONE, which has no country to read a number as", () => {
    expect(normalizePhone("50 123 4567", PHONE_REGIONS.NONE)).toBe("+501234567");
    expect(normalizePhone("(212) 555-0132", PHONE_REGIONS.NONE)).toBe("+2125550132");
    expect(normalizePhone("27821234567", PHONE_REGIONS.NONE)).toBe("+27821234567");
  });
});
