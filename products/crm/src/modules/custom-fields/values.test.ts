import { describe, expect, it } from "vitest";
import {
  builtinMapping,
  carriedValues,
  CustomFieldError,
  customFormValues,
  customRowsRefusal,
  customValueInput,
  customValueShown,
  customValueText,
  mapCustomHeaders,
  parseCustomValue,
  rowCustomValues,
  withCustomColumns,
  withCustomProblems,
  type CustomField,
} from "./values";

/**
 * The one rule for what a record may hold in a custom field (Corwin):
 * the record page, the CSV and the MCP tools all refuse through it.
 */
const field = (type: CustomField["type"], options: CustomField["options"] = []): CustomField => ({
  id: "cf_1",
  entity: "lead",
  key: "f",
  label: "Budget",
  type,
  options,
  inList: false,
  position: 1,
  archived: false,
});
const BANDS = [
  { value: "small", label: "Under 10k", tone: "good" as const },
  { value: "large", label: "Over 50k" },
  { value: "old", label: "Legacy", archived: true },
];
const refused = (f: CustomField, raw: unknown, current?: unknown) => () => parseCustomValue(f, raw, current);

describe("parseCustomValue", () => {
  it("clears a value on null, an empty string or an empty list, whatever the type", () => {
    for (const type of ["text", "number", "date", "checkbox", "select", "multiselect", "url", "email", "phone"] as const) {
      expect(parseCustomValue(field(type, BANDS), null)).toBeNull();
      expect(parseCustomValue(field(type, BANDS), "  ")).toBeNull();
      expect(parseCustomValue(field(type, BANDS), [])).toBeNull();
    }
  });

  it("keeps text trimmed and refuses text past its length", () => {
    expect(parseCustomValue(field("text"), "  Acme  ")).toBe("Acme");
    expect(parseCustomValue(field("text"), 42)).toBe("42");
    expect(refused(field("text"), "x".repeat(501))).toThrow(/at most 500/);
    expect(parseCustomValue(field("textarea"), "x".repeat(5000))).toHaveLength(5000);
    expect(refused(field("textarea"), "x".repeat(5001))).toThrow(CustomFieldError);
    expect(refused(field("text"), { a: 1 })).toThrow(/takes text/);
  });

  it("reads a number from a number or digits, spaces allowed, and refuses anything else", () => {
    expect(parseCustomValue(field("number"), 12.5)).toBe(12.5);
    expect(parseCustomValue(field("number"), "1 200")).toBe(1200);
    expect(parseCustomValue(field("number"), "-3.25")).toBe(-3.25);
    expect(refused(field("number"), "12,5")).toThrow(/is a number/);
    expect(refused(field("number"), "ten")).toThrow(CustomFieldError);
    expect(refused(field("number"), Number.POSITIVE_INFINITY)).toThrow(CustomFieldError);
  });

  it("takes a date as a calendar day only", () => {
    expect(parseCustomValue(field("date"), "2026-10-16")).toBe("2026-10-16");
    expect(refused(field("date"), "2026-02-30")).toThrow(/YYYY-MM-DD/);
    expect(refused(field("date"), "16/10/2026")).toThrow(CustomFieldError);
  });

  it("reads yes or no in the words people and spreadsheets use, and keeps false as a value", () => {
    expect(parseCustomValue(field("checkbox"), true)).toBe(true);
    expect(parseCustomValue(field("checkbox"), "Yes")).toBe(true);
    expect(parseCustomValue(field("checkbox"), "false")).toBe(false);
    expect(parseCustomValue(field("checkbox"), "0")).toBe(false);
    expect(refused(field("checkbox"), "maybe")).toThrow(/yes or no/);
  });

  it("takes a dropdown option by value or label, refuses an archived one unless the record holds it", () => {
    expect(parseCustomValue(field("select", BANDS), "small")).toBe("small");
    expect(parseCustomValue(field("select", BANDS), "over 50K")).toBe("large");
    expect(refused(field("select", BANDS), "Medium")).toThrow(/not one of Budget's options: Under 10k, Over 50k/);
    expect(refused(field("select", BANDS), "old")).toThrow(CustomFieldError);
    expect(parseCustomValue(field("select", BANDS), "old", "old")).toBe("old");
  });

  it("takes a multi-select as a list or comma-separated text, each an option, without repeats", () => {
    expect(parseCustomValue(field("multiselect", BANDS), ["small", "Over 50k", "small"])).toEqual(["small", "large"]);
    expect(parseCustomValue(field("multiselect", BANDS), "Under 10k, large")).toEqual(["small", "large"]);
    expect(refused(field("multiselect", BANDS), "small, huge")).toThrow(/“huge”/);
    expect(refused(field("multiselect", BANDS), 5)).toThrow(/list of its options/);
  });

  it("makes a bare domain a web address and refuses what is not one", () => {
    expect(parseCustomValue(field("url"), "acme.com/pricing")).toBe("https://acme.com/pricing");
    expect(parseCustomValue(field("url"), "http://acme.com")).toBe("http://acme.com");
    expect(refused(field("url"), "javascript:alert(1)")).toThrow(/web address/);
    expect(refused(field("url"), "localhost")).toThrow(CustomFieldError);
  });

  it("lower-cases an email and refuses one that is not an address", () => {
    expect(parseCustomValue(field("email"), " Omar@Meridian.AE ")).toBe("omar@meridian.ae");
    expect(refused(field("email"), "omar@")).toThrow(/email address/);
  });

  it("keeps a phone number as typed, if it has a digit and fits", () => {
    expect(parseCustomValue(field("phone"), "+971 50 123 4567")).toBe("+971 50 123 4567");
    expect(refused(field("phone"), "call me")).toThrow(/phone number/);
    expect(refused(field("phone"), "1".repeat(41))).toThrow(CustomFieldError);
  });
});

describe("customValueText and customValueInput", () => {
  it("writes each type as people read it, and as its box starts", () => {
    expect(customValueText(field("checkbox"), false)).toBe("No");
    expect(customValueText(field("select", BANDS), "small")).toBe("Under 10k");
    expect(customValueText(field("select", BANDS), "gone_away")).toBe("Gone away");
    expect(customValueText(field("multiselect", BANDS), ["small", "large"])).toBe("Under 10k, Over 50k");
    expect(customValueText(field("number"), 1200.5)).toBe("1,200.5");
    expect(customValueText(field("text"), undefined)).toBeNull();
    // A screen reads a date as every other date on Fennec does; CSV keeps the ISO day.
    expect(customValueText(field("date"), "2027-03-31")).toBe("2027-03-31");
    expect(customValueShown(field("date"), "2027-03-31")).toBe("31/03/2027");
    expect(customValueShown(field("number"), 1200.5)).toBe("1,200.5");
    expect(customValueInput(field("checkbox"), true)).toBe("true");
    expect(customValueInput(field("multiselect", BANDS), ["large"])).toBe("Over 50k");
    expect(customValueInput(field("number"), 1200.5)).toBe("1200.5");
  });

  it("appends the active fields to a CSV under their labels", () => {
    const [headers, rows] = withCustomColumns(["Name"], [["Ada"], ["Bo"]], [field("select", BANDS), { ...field("text"), key: "g", label: "Gone", archived: true }], [
      { f: "large", g: "kept" },
      undefined,
    ]);
    expect(headers).toEqual(["Name", "Budget"]);
    expect(rows).toEqual([
      ["Ada", "Over 50k"],
      ["Bo", ""],
    ]);
  });
});

/** Corwin: custom fields wherever a field appears: create forms, conversion and the CSV imports. */
const on = (entity: CustomField["entity"], key: string, type: CustomField["type"], options: CustomField["options"] = []): CustomField => ({
  ...field(type, options),
  entity,
  key,
  label: key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
});

describe("carriedValues (lead to opportunity)", () => {
  const lead = [
    on("lead", "budget", "number"),
    on("lead", "band", "select", BANDS),
    on("lead", "tags", "multiselect", BANDS),
    on("lead", "brief", "textarea"),
    on("lead", "kickoff", "date"),
    on("lead", "lead_only", "text"),
  ];
  const values = { budget: 1200, band: "small", tags: ["small", "large"], brief: "Two sites", kickoff: "2026-11-02", lead_only: "x" };

  it("fills each field of the same key and type, and leaves the rest on the lead", () => {
    const deal = [on("deal", "budget", "number"), on("deal", "brief", "text"), on("deal", "other", "text")];
    expect(carriedValues(lead, values, deal, {})).toEqual({ budget: 1200, brief: "Two sites" });
  });

  it("matches a dropdown's option by label, whatever value the target stores", () => {
    const relabelled = [
      { value: "s", label: "under 10k" },
      { value: "l", label: "Over 50k" },
    ];
    const deal = [on("deal", "band", "select", relabelled), on("deal", "tags", "multiselect", relabelled)];
    expect(carriedValues(lead, values, deal, {})).toEqual({ band: "s", tags: ["s", "l"] });
  });

  it("skips a value the target refuses, a different type, an archived field and a blank one", () => {
    const deal = [
      on("deal", "band", "select", [{ value: "x", label: "Elsewhere" }]),
      on("deal", "kickoff", "text"),
      { ...on("deal", "budget", "number"), archived: true },
      on("deal", "brief", "text"),
    ];
    // "Two sites" fits text; the rest do not carry.
    expect(carriedValues(lead, values, deal, {})).toEqual({ brief: "Two sites" });
    expect(carriedValues(lead, { ...values, brief: "x".repeat(501) }, deal, {})).toEqual({});
    expect(carriedValues(lead, {}, deal, {})).toEqual({});
  });

  it("never overwrites what the target already holds", () => {
    const contact = [on("contact", "budget", "number"), on("contact", "kickoff", "date")];
    expect(carriedValues(lead, values, contact, { budget: 99 })).toEqual({ kickoff: "2026-11-02" });
  });
});

describe("create forms and CSV imports", () => {
  const fields = [on("lead", "budget", "number"), on("lead", "tags", "multiselect", BANDS), on("lead", "industry_tier", "text")];

  it("reads a create form's filled boxes only", () => {
    const form = new Map([
      ["cf.budget", "1 200"],
      ["cf.tags", "small,large"],
      ["cf.industry_tier", "  "],
    ]);
    expect(customFormValues(form, fields)).toEqual({ budget: "1 200", tags: "small,large" });
    // The multi-select's joined values are what the one rule reads.
    expect(parseCustomValue(fields[1]!, "small,large")).toEqual(["small", "large"]);
  });

  it("maps a heading to a field by label or key, ahead of the built-in guess", () => {
    const mapping = mapCustomHeaders(["Name", "Industry tier", "BUDGET", "tags ", "Notes"], ["fullName", "vertical", "skip", "skip", "notes"], fields);
    expect(mapping).toEqual(["fullName", "cf:industry_tier", "cf:budget", "cf:tags", "notes"]);
    expect(builtinMapping(mapping)).toEqual(["fullName", "skip", "skip", "skip", "notes"]);
  });

  it("checks each row's values, leaving blanks out and naming the field that refused", () => {
    const mapping = ["fullName", "cf:budget", "cf:tags", "cf:gone"];
    expect(rowCustomValues(["Ada", "1 200", "Under 10k, Over 50k", "x"], mapping, fields)).toEqual({ values: { budget: 1200, tags: ["small", "large"] } });
    expect(rowCustomValues(["Ada", "", "", ""], mapping, fields)).toEqual({ values: {} });
    expect(rowCustomValues(["Ada", "lots", "", ""], mapping, fields)).toEqual({ error: "Budget is a number, such as 1200 or 12.5." });
  });

  it("puts a refused value on its preview row, and refuses a one-step file by rows", () => {
    const preview = [
      { index: 0, problem: null },
      { index: 1, problem: "Missing name" },
      { index: 2, problem: null },
    ];
    const rows = [["Ada", "12"], ["", "lots"], ["Bo", "lots"]];
    expect(withCustomProblems(preview, rows, ["fullName", "cf:budget"], fields).map((r) => r.problem)).toEqual([
      null,
      "Missing name",
      "Budget is a number, such as 1200 or 12.5.",
    ]);
    expect(customRowsRefusal(new Map([["Budget is a number, such as 1200 or 12.5.", [2, 3]], ["Tags holds at most 20 options.", [9]]]))).toBe(
      "Rows 2, 3: Budget is a number, such as 1200 or 12.5. Row 9: Tags holds at most 20 options. Nothing was imported.",
    );
  });
});

/** Corwin: money (an amount with its currency) and a link to one record. */
describe("money and relation fields", () => {
  const money = { ...field("money"), label: "Budget", currencies: ["USD", "AED"] };
  const account = { ...field("relation"), label: "Account", target: "company" as const };

  it("reads money as text, an agent's object or the stored shape, in whole cents with its currency", () => {
    expect(parseCustomValue(money, "12 500.50 USD")).toEqual({ amountCentimes: "1250050", currency: "USD" });
    expect(parseCustomValue(money, "aed 1,234.5")).toEqual({ amountCentimes: "123450", currency: "AED" });
    expect(parseCustomValue(money, "1 234,56")).toEqual({ amountCentimes: "123456", currency: "USD" });
    expect(parseCustomValue(money, { amount: "99", currency: "AED" })).toEqual({ amountCentimes: "9900", currency: "AED" });
    expect(parseCustomValue(money, { amountCentimes: "5", currency: "USD" })).toEqual({ amountCentimes: "5", currency: "USD" });
    expect(parseCustomValue(money, 40)).toEqual({ amountCentimes: "4000", currency: "USD" });
  });

  it("refuses money in a currency the workspace does not bill in, unless the record holds it, and anything not an amount", () => {
    expect(refused(money, "10 EUR")).toThrow(/one of this workspace's currencies: USD, AED/);
    expect(parseCustomValue(money, "10 EUR", { amountCentimes: "100", currency: "EUR" })).toEqual({ amountCentimes: "1000", currency: "EUR" });
    expect(refused(money, "USD 10 AED")).toThrow(/amount with its currency/);
    expect(refused(money, "ten dollars")).toThrow(CustomFieldError);
    expect(refused(money, "1.234")).toThrow(CustomFieldError);
    expect(refused(money, "1000000000000 USD")).toThrow(/too large/);
    // Without the workspace's list (a pure caller), any code goes, but one is needed.
    expect(refused(field("money"), "10")).toThrow(/amount with its currency/);
  });

  it("gives the workspace's default currency as the example", () => {
    const dirhams = { ...money, currencies: ["AED", "USD"] };
    expect(refused(dirhams, "ten")).toThrow("Budget is an amount with its currency, such as 12 500.50 AED.");
  });

  it("writes money as people read it, as its box starts and back through an import", () => {
    const stored = { amountCentimes: "1250050", currency: "USD" };
    expect(customValueText(money, stored)).toBe("12 500.50 USD");
    expect(customValueInput(money, stored)).toBe("12500.50 USD");
    expect(customValueInput(money, { amountCentimes: "100", currency: "AED" })).toBe("1 AED");
    expect(parseCustomValue(money, customValueText(money, stored))).toEqual(stored);
    expect(customValueText(money, "junk")).toBeNull();
  });

  it("posts a money box with its currency, as one value", () => {
    const form = new Map([["cf.f", " 12 500 "], ["cf.f.currency", "AED"]]);
    expect(customFormValues(form, [money])).toEqual({ f: "12 500 AED" });
  });

  it("holds a relation as its target's id, and names it from the records looked up", () => {
    expect(parseCustomValue(account, " cmp_0abc123 ")).toBe("cmp_0abc123");
    expect(refused(account, "lead_0abc123")).toThrow(/links to one company/);
    expect(refused(account, "Acme")).toThrow(/send its id/);
    const names = new Map([["cmp_0abc123", { name: "Acme", href: "/companies/cmp_0abc123" }]]);
    expect(customValueText(account, "cmp_0abc123", names)).toBe("Acme");
    // Deleted or archived: not among the names, so nothing.
    expect(customValueText(account, "cmp_gone", names)).toBeNull();
    expect(customValueText(account, "cmp_0abc123")).toBe("cmp_0abc123");
  });

  it("leaves a relation's import cell as typed, for the writer to look up", () => {
    const fields = [{ ...account, key: "account" }];
    expect(rowCustomValues(["Acme Ltd "], ["cf:account"], fields)).toEqual({ values: { account: "Acme Ltd" } });
  });

  it("carries a lead's money and link to an opportunity field of the same type and target", () => {
    const lead = [{ ...money, key: "budget" }, { ...account, key: "account" }];
    const deal = [
      { ...money, key: "budget", entity: "deal" as const },
      { ...account, key: "account", entity: "deal" as const, target: "contact" as const },
    ];
    expect(carriedValues(lead, { budget: { amountCentimes: "100", currency: "AED" }, account: "cmp_0abc123" }, deal, {})).toEqual({
      budget: { amountCentimes: "100", currency: "AED" },
    });
  });
});

describe("the add-field form's list box", () => {
  it("has its words for every list a field can be a column on", async () => {
    const { LISTED } = await import("./values");
    const en = (await import("../../../messages/en.json")).default as { settings: { customize: { inList: Record<string, string> } } };
    const missing = Object.entries(LISTED).filter(([entity, list]) => list && !en.settings.customize.inList[entity]).map(([entity]) => entity);
    expect(missing).toEqual([]);
  });
});
