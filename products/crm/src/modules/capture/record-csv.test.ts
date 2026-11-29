import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomField } from "@/modules/custom-fields/values";
import { csvDay, csvInstant, importColumns, userNamed } from "./record-csv";

describe("csv dates", () => {
  beforeEach(() => vi.stubEnv("BUSINESS_TIMEZONE", "Asia/Dubai"));
  afterEach(() => vi.unstubAllEnvs());

  it("reads a day written ISO or day first, and an export's timestamp as its business day", () => {
    expect(csvDay("2026-03-28")).toBe("2026-03-28");
    expect(csvDay("28/03/2026")).toBe("2026-03-28");
    expect(csvDay("1.4.2026")).toBe("2026-04-01");
    // 22:30 UTC on the 27th is the 28th in Dubai.
    expect(csvDay("2026-03-27T22:30:00Z")).toBe("2026-03-28");
    for (const bad of ["31/02/2026", "next week", "03/28/2026", ""]) expect(csvDay(bad)).toBeNull();
  });

  it("reads a moment on the business clock, a bare day at the bound asked for", () => {
    expect(csvInstant("28/03/2026 09:30", "close")?.toISOString()).toBe("2026-03-28T05:30:00.000Z");
    expect(csvInstant("2026-03-28", "start")?.toISOString()).toBe("2026-03-27T20:00:00.000Z");
    expect(csvInstant("soon", "start")).toBeNull();
  });
});

describe("importColumns", () => {
  const fields = [{ key: "tier", label: "Tier", archived: false }] as CustomField[];
  const allowed = ["title", "email", "skip"] as const;

  it("keeps the guess, and sets each heading the caller named, by heading in any case", () => {
    expect(importColumns(["Deal", "Mail", "Level"], ["skip", "email", "skip"], { deal: "title", LEVEL: "tier" }, allowed, fields)).toEqual(["title", "email", "cf:tier"]);
    expect(importColumns(["A"], ["skip"], { a: "cf:tier" }, allowed, fields)).toEqual(["cf:tier"]);
    expect(importColumns(["A", "B"], ["skip", "skip"], ["title"], allowed, fields)).toEqual(["title", "skip"]);
  });

  it("refuses a heading the file lacks or a field the import does not fill, naming what it does", () => {
    expect(() => importColumns(["A"], ["skip"], { B: "title" }, allowed, fields)).toThrow("“B” is not a heading in this file. Its headings are A.");
    expect(() => importColumns(["A"], ["skip"], { A: "headline" }, allowed, fields)).toThrow("It takes title, email, skip, cf:tier.");
  });
});

describe("userNamed", () => {
  const people = [
    { id: "usr_a", name: "Sam Rep", email: "sam@example.test", disabledAt: null },
    { id: "usr_b", name: "Lee Gone", email: "lee@example.test", disabledAt: new Date() },
  ];
  it("finds a person by email or name, and leaves out someone who has left when asked", () => {
    expect(userNamed(people, "SAM@example.test", true)).toEqual({ id: "usr_a" });
    expect(userNamed(people, " sam rep ", true)).toEqual({ id: "usr_a" });
    expect(userNamed(people, "Lee Gone", false)).toEqual({ id: "usr_b" });
    expect(userNamed(people, "Lee Gone", true)).toMatchObject({ error: expect.stringContaining("Nobody active on the team") });
  });
});
