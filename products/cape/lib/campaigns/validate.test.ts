import { describe, expect, it } from "vitest";
import { BUILTIN_OUTBOUND } from "./builtin";
import { outcomeSetDefinition, setProblems } from "./validate";

describe("an outcome set's definition", () => {
  it("a copy of the built-in outbound set, its `no-contact` group included, can be saved as it is", () => {
    expect(outcomeSetDefinition.safeParse(BUILTIN_OUTBOUND.definition).success).toBe(true);
    expect(setProblems(BUILTIN_OUTBOUND.definition, "outbound")).toEqual([]);
  });

  it("an outcome's code still takes no hyphen", () => {
    const [connected, ...rest] = BUILTIN_OUTBOUND.definition.groups;
    const hyphened = { groups: [{ ...connected, outcomes: [{ ...connected.outcomes[0], code: "spoke-to" }, ...connected.outcomes.slice(1)] }, ...rest] };
    expect(outcomeSetDefinition.safeParse(hyphened).success).toBe(false);
  });
});
