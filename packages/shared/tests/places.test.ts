import { describe, expect, it } from "vitest";
import { suitePlaces } from "../src/apps/places.ts";
import { grantedLinks } from "../src/apps/registry.ts";

const link = (id: string, current = false) => ({ id, name: `${id}'s own name`, tagline: "", href: `https://${id}.example.com/`, current });
const drawn = (ids: string[], here = "") => suitePlaces(ids.map((id) => link(id, id === here))).map((group) => group.rows.map((row) => row.name));

describe("the menu's places", () => {
  it("draws signatures under documents, and as a row of its own without them", () => {
    expect(drawn(["corsac", "fennec", "library"])).toEqual([["Customers"], ["Documents", "Signatures"]]);
    expect(drawn(["corsac", "fennec"])).toEqual([["Customers"], ["Signatures"]]);
  });

  it("keeps an app that is no place, under its own name", () => {
    expect(drawn(["pulse", "management"])).toEqual([["Today"], ["Settings"], ["pulse's own name"]]);
  });

  it("puts Today first wherever Admin is, also for somebody who does not have Admin, who gets no Settings", () => {
    const all = [link("fennec", true), link("cape"), link("management")];
    const rows = (apps: string[] | null) => suitePlaces(grantedLinks(all, apps)).flatMap((group) => group.rows.map((row) => [row.name, row.href]));
    const today = ["Today", "https://management.example.com/today"];
    expect(rows(["fennec"])).toEqual([today, ["Customers", "https://fennec.example.com/"]]);
    expect(rows(["fennec", "management"])).toEqual([today, ["Customers", "https://fennec.example.com/"], ["Settings", "https://management.example.com/"]]);
    expect(rows(null)[0]).toEqual(today);
    expect(drawn(["fennec", "cape"])).toEqual([["Customers"], ["Phone"]]);
  });

  it("leaves Today out of Work's own menu, whose Home is the day", () => {
    expect(drawn(["sechura", "management"], "sechura")).toEqual([["Work"], ["Settings"]]);
    expect(drawn(["sechura", "management"])).toEqual([["Today"], ["Work"], ["Settings"]]);
  });

  it("does not take being in Admin for being on Today", () => {
    const [today, settings] = suitePlaces([{ ...link("management", true), href: "" }]);
    expect(today!.rows[0]).toMatchObject({ id: "today", app: "management", href: "/today", current: false });
    expect(settings!.rows[0]!.current).toBe(true);
  });

  it("offers outreach under customers, and not in the app that holds it", () => {
    expect(drawn(["growth", "fennec", "pampas"], "fennec")).toEqual([["Customers", "Outreach"], ["Marketing", "Forms"]]);
    expect(drawn(["growth", "fennec"], "growth")).toEqual([["Customers"], ["Marketing"]]);
    expect(drawn(["growth"])).toEqual([["Marketing"]]);
    const outreach = suitePlaces([link("growth"), link("fennec")])[0]?.rows[1];
    expect(outreach).toMatchObject({ id: "outreach", app: "growth", href: "https://growth.example.com/outreach" });
  });
});
