import { describe, expect, it } from "vitest";
import { buildWorkspaceProfile, parseWorkspaceProfile } from "../src/contracts/workspace-profile.ts";
import { countryChoices } from "../src/format/countries.ts";

describe("where the company works, in the workspace profile", () => {
  const wire = (more: object) => parseWorkspaceProfile({ v: 1, name: "Larkmoor", domain: null, brand: null, ...more });

  it("carries a real country and time zone from Admin to a product", () => {
    const sent = JSON.parse(JSON.stringify(buildWorkspaceProfile({ name: "Larkmoor", country: "GB", timeZone: "Europe/London" })));
    expect(parseWorkspaceProfile(sent)).toMatchObject({ country: "GB", timeZone: "Europe/London" });
  });

  it("leaves out what nobody set and what is not one, and keeps the rest of the profile", () => {
    expect(buildWorkspaceProfile({ name: "Larkmoor", country: null, timeZone: null })).toEqual({ v: 1, name: "Larkmoor", domain: null, brand: null });
    expect(wire({ country: "gb", timeZone: "Mars/Olympus" })).toEqual({ v: 1, name: "Larkmoor", domain: null, brand: null });
    expect(wire({ country: 44, timeZone: ["UTC"] })).not.toHaveProperty("country");
  });

  it("offers every country once, by a name a person reads", () => {
    const all = countryChoices();
    expect(new Set(all.map((c) => c.code)).size).toBe(all.length);
    expect(all.find((c) => c.code === "ZA")?.name).toBe("South Africa");
    expect(all.filter((c) => c.name === c.code)).toEqual([]);
  });
});
