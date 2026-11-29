import { describe, expect, it } from "vitest";
import { activityActor } from "./activity-words";

describe("activityActor", () => {
  it("names an MCP call as the person through an assistant, never as the person alone", () => {
    expect(activityActor("mcp", "Ada Lovelace")).toEqual({ name: "Ada Lovelace, through an assistant", machine: true, person: false });
  });

  it("falls back to an agent when the gateway named nobody", () => {
    expect(activityActor("mcp", null).name).toBe("An agent");
    expect(activityActor("mcp", "  ").name).toBe("An agent");
  });

  it("keeps a person's own action as their email", () => {
    expect(activityActor("ada@example.com")).toEqual({ name: "ada@example.com", machine: false, person: true });
  });
});
