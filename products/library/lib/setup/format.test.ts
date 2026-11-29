import { describe, expect, it } from "vitest";
import { parseSetup } from "./format";

const refusal = (input: unknown) => {
  try {
    parseSetup(input);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error("it was taken");
};

describe("parseSetup's refusals, as a manager reads them", () => {
  it("say where a setup is downloaded, in the screen's own words", () => {
    expect(refusal("{ not json")).toBe("That file is not JSON. Download a setup from Settings, Setup file, and apply that.");
  });

  it("call it what every screen calls it, a Vulpes setup", () => {
    expect(refusal([])).toBe("That is not a Vulpes setup: it is not a JSON object.");
    expect(refusal({ format: "fennec-setup", version: 1 })).toMatch(/^That is not a Vulpes setup: its format is "fennec-setup"/);
    expect(refusal({ format: "library-setup", version: 99 })).toMatch(/written by a newer Vulpes; this one reads version/);
  });
});
