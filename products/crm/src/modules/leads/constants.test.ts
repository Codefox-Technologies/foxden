import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import {
  COMPANY_SIZE_LABELS,
  COMPANY_SIZES,
  LEAD_SOURCE_LABELS,
  LEAD_SOURCES,
  contactChannel,
  humanizeOption,
  leadSourceLabel,
  lookOf,
  optionsWithStored,
  picklistDefault,
  type PicklistLooks,
} from "./constants";

/**
 * The edit modals post every field on every save, so an option list that cannot
 * represent what is stored is a delete button: the `<select>` falls back to the
 * blank option and the save clears the column. Imports and MCP `update_lead`
 * store the source's own spelling, which is never one of these enums.
 */
describe("optionsWithStored", () => {
  const label = (v: string) => `label:${v}`;

  it("keeps an imported free-text value selectable, first in the list", () => {
    const opts = optionsWithStored(LEAD_SOURCES, "Sales Navigator", label);
    expect(opts[0]).toEqual({ value: "Sales Navigator", label: "Sales Navigator" });
    expect(opts).toHaveLength(LEAD_SOURCES.length + 1);
  });

  it("does not duplicate a stored value that is already an option", () => {
    const opts = optionsWithStored(COMPANY_SIZES, "sme", label);
    expect(opts).toHaveLength(COMPANY_SIZES.length);
    expect(opts).toContainEqual({ value: "sme", label: "label:sme" });
  });

  it("renders the plain, translated list when nothing is stored", () => {
    expect(optionsWithStored(LEAD_SOURCES, "", label)).toEqual(
      LEAD_SOURCES.map((s) => ({ value: s, label: `label:${s}` })),
    );
  });
});

describe("humanizeOption", () => {
  // A configured option has no key in messages/en.json, and next-intl renders a
  // missing key as the key path — so without this the dropdown would offer
  // "leads.new.leadSourceOptions.trade_show".
  it("reads an option the catalogue has never heard of", () => {
    expect(humanizeOption("trade_show")).toBe("Trade show");
    expect(humanizeOption("partner-intro")).toBe("Partner intro");
    expect(humanizeOption("referral")).toBe("Referral");
  });
  it("never returns nothing", () => {
    expect(humanizeOption("_")).toBe("_");
    expect(humanizeOption("")).toBe("");
  });
});

// The leads list and a deal's From-lead card print a lead source through this,
// so the deal page names a source exactly as the list does.
describe("leadSourceLabel", () => {
  const messages: Record<string, string> = { "new.leadSourceOptions.sales_navigator": "Sales Navigator" };
  const t = Object.assign((key: string) => messages[key] ?? `leads.${key}`, { has: (key: string) => key in messages });

  it("prefers the catalogue, then a configured option tidied, then the text as typed", () => {
    expect(leadSourceLabel("sales_navigator", [], t)).toBe("Sales Navigator");
    expect(leadSourceLabel(" trade_show ", ["trade_show"], t)).toBe("Trade show");
    expect(leadSourceLabel("Lusha; mobile DNC-flagged", ["trade_show"], t)).toBe("Lusha; mobile DNC-flagged");
  });
  it("names nothing when nothing was recorded", () => {
    expect(leadSourceLabel(null, ["trade_show"], t)).toBeNull();
    expect(leadSourceLabel("  ", ["trade_show"], t)).toBeNull();
  });
  // Settings → Picklists (Corwin): an admin's label wins over the catalogue's.
  it("puts the label Settings → Picklists gave a value first", () => {
    const looks: PicklistLooks = { lead_source: { sales_navigator: { label: "Sales Nav", tone: "accent", isDefault: false } }, company_size: {} };
    expect(leadSourceLabel("sales_navigator", [], t, looks)).toBe("Sales Nav");
    expect(leadSourceLabel(" trade_show ", ["trade_show"], t, looks)).toBe("Trade show");
  });
});

// A value with no row reads as it always did; a default no longer offered is no default.
describe("picklist looks", () => {
  const looks: PicklistLooks = {
    lead_source: {
      referral: { label: null, tone: "good", isDefault: false },
      event: { label: "Events", tone: null, isDefault: true },
    },
    company_size: {},
  };
  it("finds a value's look by its own key, never the prototype's", () => {
    expect(lookOf(looks, "lead_source", " referral ")?.tone).toBe("good");
    // However it was typed, as a report groups it.
    expect(lookOf(looks, "lead_source", "REFERRAL")?.tone).toBe("good");
    expect(lookOf(looks, "lead_source", "Referral; via a partner")).toBeUndefined();
    expect(lookOf(looks, "lead_source", "constructor")).toBeUndefined();
    expect(lookOf(looks, "company_size", "referral")).toBeUndefined();
    expect(lookOf(undefined, "lead_source", "referral")).toBeUndefined();
  });
  it("starts a form on the default only while the list offers it", () => {
    expect(picklistDefault(looks, "lead_source", ["referral", "event"])).toBe("event");
    expect(picklistDefault(looks, "lead_source", ["referral"])).toBe("");
    expect(picklistDefault(looks, "company_size", ["sme"])).toBe("");
  });
});

/**
 * A grep test, because what it guards
 * is the *absence* of something, which no type-level check can see.
 *
 * `z.enum(LEAD_SOURCES)` compiles perfectly and reads like validation. What it
 * actually does on an instance that configured its own lists is refuse, on
 * save, exactly the options the page just rendered from `getSettings` — the
 * dropdown and its own action disagreeing about the same field. It shipped
 * that way on the lead detail page's inline editor and nothing went red.
 *
 * These lists are the FALLBACK. Anything closing the set does it against
 * `settings.leadSources` / `settings.companySizes` via `offeredOption`.
 */
describe("nothing validates against the fallback lists", () => {
  it("has no z.enum over them anywhere under src/", async () => {
    const { readdir, readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const root = new URL("../../", import.meta.url).pathname; // src/
    const offenders: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) await walk(path);
        // `constants.ts` is skipped because it is the file that declares them,
        // and the only thing it can do with the phrase is talk about it.
        else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith(".test.ts") && path !== join(root, "modules/leads/constants.ts")) {
          const src = await readFile(path, "utf8");
          if (/z\.enum\(\s*(LEAD_SOURCES|COMPANY_SIZES)\s*\)/.test(src)) {
            offenders.push(path.slice(root.length));
          }
        }
      }
    };
    await walk(root);
    expect(offenders).toEqual([]);
  });
});

describe("contactChannel", () => {
  const none = { email: null, phone: null, hqPhone: null, directPhone: null };

  it("is switchboard when the HQ line is the only way in", () => {
    expect(contactChannel({ ...none, hqPhone: "011 555 0100" })).toBe("switchboard");
  });

  it("is personal as soon as any personal channel exists, HQ or not", () => {
    for (const k of ["email", "phone", "directPhone"] as const) {
      expect(contactChannel({ ...none, hqPhone: "011 555 0100", [k]: "x" })).toBe("personal");
    }
  });

  it("is none with no channel at all", () => {
    expect(contactChannel(none)).toBe("none");
  });
});

// The report engine labels options from these copies, since the MCP image has
// no messages/ directory; a label changed in one place only would name one
// source two ways.
describe("the option labels code without a translator reads", () => {
  it("are the catalogue's, key for key", () => {
    expect(Object.fromEntries(LEAD_SOURCE_LABELS)).toEqual(en.leads.new.leadSourceOptions);
    expect(Object.fromEntries(COMPANY_SIZE_LABELS)).toEqual(en.leads.new.companySizeOptions);
  });
});
