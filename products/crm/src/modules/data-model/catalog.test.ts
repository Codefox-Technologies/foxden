import { readFileSync } from "node:fs";
import path from "node:path";
import { Column, is, SQL } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { builtinFields, CUSTOMIZABLE, OBJECT_KEYS, OBJECTS } from "./catalog";
import { fieldShown, hiddenColumnsWithFields } from "./hidden-fields";

/**
 * The catalogue is what Customize draws, what `list_fields` answers and what
 * the report engine may put in SQL, so a slip here is a wrong screen, a wrong
 * answer to an agent and a query against the wrong column at once.
 */

// `features.cloudtalk()` reads env(), which wants these; nothing here connects.
process.env.DATABASE_URL ??= "postgres://u:p@localhost:5432/test";
process.env.APP_SECRET ??= "test-secret-at-least-32-characters-long";

const savedModules = process.env.DISABLED_MODULES;
afterEach(() => {
  if (savedModules === undefined) delete process.env.DISABLED_MODULES;
  else process.env.DISABLED_MODULES = savedModules;
});

describe("the data-model catalogue", () => {
  it("describes the four Customize record types and the report ones", () => {
    expect(Object.keys(OBJECTS)).toEqual([...OBJECT_KEYS]);
    expect(CUSTOMIZABLE).toEqual(["lead", "contact", "company", "deal"]);
  });

  // A key is what an agent filters by and a widget is saved with: two fields
  // under one key would make one of them unreachable.
  it("gives every field a key, and a label people can tell apart, once per record type", () => {
    for (const key of OBJECT_KEYS) {
      const fields = OBJECTS[key].fields;
      expect(new Set(fields.map((f) => f.key)).size, key).toBe(fields.length);
      expect(new Set(fields.map((f) => f.label.toLowerCase())).size, key).toBe(fields.length);
    }
  });

  // The engine puts `column` into SQL for the object's table. A column of
  // another table would be a different query, or an error, at run time.
  it("reads every column from its own record type's table", () => {
    for (const key of OBJECT_KEYS) {
      const def = OBJECTS[key];
      for (const field of def.fields) {
        if (is(field.column, Column)) expect(field.column.table, `${key}.${field.key}`).toBe(def.table);
        else expect(is(field.column, SQL), `${key}.${field.key}`).toBe(true);
      }
      // A record type made of a subquery names its columns under the subquery's own name.
      if (def.owner) expect(is(def.owner, Column) ? def.owner.table : is(def.table, SQL), key).toBe(is(def.owner, Column) ? def.table : true);
    }
  });

  it("names the list or the fixed values behind every dropdown, never both", () => {
    for (const key of OBJECT_KEYS) {
      for (const field of OBJECTS[key].fields) {
        const name = `${key}.${field.key}`;
        if (field.type === "select" || field.type === "multiselect") {
          expect(Boolean(field.list) !== Boolean(field.closed?.length), name).toBe(true);
        } else if (field.type !== "stage") {
          expect(field.list ?? field.closed, name).toBeUndefined();
        }
      }
    }
  });

  it("offers only dates to bucket by and only numbers to sum", () => {
    for (const key of OBJECT_KEYS) {
      for (const field of OBJECTS[key].fields) {
        if (field.report?.date) expect(["date", "datetime"], `${key}.${field.key}`).toContain(field.type);
        if (field.report?.measure) expect(["number", "money"], `${key}.${field.key}`).toContain(field.type);
      }
    }
  });

  // Mirrored so the catalogue never loads the services; equal so it cannot drift.
  it("keeps the same task types and SLA clocks as the services, and reads the disqualify reasons from the instance", async () => {
    const { TASK_KINDS, TASK_SLA_KINDS } = await import("@/modules/tasks/service");
    const closed = (object: "lead" | "task", key: string) =>
      OBJECTS[object].fields.find((f) => f.key === key)?.closed;
    const reason = OBJECTS.lead.fields.find((f) => f.key === "disqualifiedReasonCode");
    expect([reason?.closed, reason?.list]).toEqual([undefined, "disqualify_reason"]);
    expect(closed("task", "kind")).toEqual(TASK_KINDS);
    expect(closed("task", "slaKind")).toEqual(TASK_SLA_KINDS);
  });

  it("leaves out a switched-off module's fields, and only those", () => {
    process.env.DISABLED_MODULES = "";
    const on = Object.fromEntries(OBJECT_KEYS.map((key) => [key, builtinFields(key).map((f) => f.key)]));
    for (const key of ["lead", "contact", "company", "deal"] as const) expect(on[key], key).toContain("partnerId");
    expect(on.deal).toContain("whatWouldChange");

    process.env.DISABLED_MODULES = "partners";
    const off = Object.fromEntries(OBJECT_KEYS.map((key) => [key, builtinFields(key).map((f) => f.key)]));
    for (const key of OBJECT_KEYS) {
      // Partners and partnership leads go with their module, whole (PART-09).
      expect(off[key], key).toEqual(key === "partner" || key === "partner_lead" ? [] : on[key]!.filter((k) => k !== "partnerId"));
    }

    process.env.DISABLED_MODULES = "winBack";
    expect(builtinFields("deal").map((f) => f.key)).toEqual(
      on.deal!.filter(
        (k) =>
          ![
            "detailedExplanation",
            "objections",
            "competitor",
            "previousProposal",
            "whatWouldChange",
            "suggestedWinbackDate",
          ].includes(k),
      ),
    );
  });

  // Production has every module on: the lists are the whole catalogue there.
  it("keeps every field where nothing is switched off", () => {
    process.env.DISABLED_MODULES = "";
    for (const key of ["lead", "contact", "company", "deal", "task", "activity"] as const) {
      expect(builtinFields(key), key).toHaveLength(OBJECTS[key].fields.length);
    }
  });
});

/**
 * Hidden fields (Corwin). A field is offered for hiding only once its
 * record page asks `fieldShown` about it, so Hide never leaves a value on
 * screen; the list columns a hidden field also is go with it.
 */
describe("hidden fields", () => {
  const PAGES: Record<string, string> = {
    lead: "leads/[id]/page.tsx",
    contact: "contacts/[id]/page.tsx",
    company: "companies/[id]/page.tsx",
    deal: "deals/[id]/page.tsx",
  };

  it("offers only fields its record page asks about", () => {
    for (const object of OBJECT_KEYS) {
      const hideable = OBJECTS[object].fields.filter((f) => f.hideable).map((f) => f.key);
      if (!(CUSTOMIZABLE as readonly string[]).includes(object)) {
        expect(hideable, object).toEqual([]);
        continue;
      }
      const page = readFileSync(path.join(__dirname, "../../app/(crm)", PAGES[object]!), "utf8");
      for (const key of hideable) expect(page, `${object}.${key}`).toMatch(new RegExp(`shown\\((?:"${object}", )?"${key}"\\)`));
    }
  });

  it("answers shown or not, and hides the list columns a field also is", () => {
    expect(fieldShown(["lead.vertical"], "lead", "vertical")).toBe(false);
    expect(fieldShown(["lead.vertical"], "contact", "vertical")).toBe(true);
    expect(hiddenColumnsWithFields(["contacts.source"], ["lead.location", "contact.jobTitle", "lead.vertical"])).toEqual([
      "contacts.source",
      "leads.location",
      "leads.jobTitle",
    ]);
  });
});
