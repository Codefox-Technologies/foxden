import { describe, expect, it } from "vitest";
import { agentLevelRefusal } from "./service";

describe("agentLevelRefusal", () => {
  it("says what an agent may hold in level words and the product's name", () => {
    expect(agentLevelRefusal("corsac", "admin")).toBe("An agent can only be given Can use in Corsac. Can manage is for a person.");
    expect(agentLevelRefusal("fennec", "manager")).toBe("An agent can only be given Can use in Fennec. Team lead is for a person.");
  });

  it("never prints a stored role or an app id", () => {
    expect(agentLevelRefusal("communications", "admin")).not.toMatch(/admin|member|communications|:/);
  });
});
