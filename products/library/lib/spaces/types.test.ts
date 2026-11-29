import { describe, expect, it } from "vitest";
import { agentsIn, rightWithType, widensReach, type SpaceType } from "./types";

const type = (over: Partial<SpaceType> = {}): SpaceType => ({
  id: "spt_1",
  key: "clients",
  singular: "Client",
  plural: "Clients",
  position: 2,
  railCap: 6,
  goLetters: false,
  look: "face",
  icon: null,
  emoji: null,
  link: { app: "fennec", recordType: "company" },
  holdsRooms: true,
  outsideSharing: true,
  forOneParty: true,
  defaultVisibility: "org",
  graphSlot: 2,
  columns: ["record", "pages"],
  legacyKind: "client",
  agents: "write",
  startingTemplateId: null,
  staleAfterDays: 180,
  instructionsTemplateId: null,
  linkMentions: "suggest",
  ...over,
});

describe("what AI may do in a type's spaces (0049)", () => {
  const at = (agents: SpaceType["agents"] | null, over: { kind?: string; memberRight?: string | null } = {}) => ({ kind: over.kind ?? "shared", type: agents ? type({ agents }) : null, memberRight: over.memberRight ?? null });
  const agent = { kind: "agent" as const };

  it("raises an agent with no row from reading to editing where its type says write, and nowhere else", () => {
    expect(rightWithType("read", at("write"), agent)).toBe("edit");
    expect(rightWithType("read", at("suggest"), agent)).toBe("read");
    expect(rightWithType("read", at("read"), agent)).toBe("read");
  });

  it("never lets anyone read, never gives manage, and never moves a person, a row, a mirror or a personal space", () => {
    expect(rightWithType(null, at("write"), agent)).toBeNull();
    expect(rightWithType("read", at("write"), { kind: "person" })).toBe("read");
    expect(rightWithType("read", at("write"), {})).toBe("read");
    expect(rightWithType("read", at("write", { memberRight: "read" }), agent)).toBe("read");
    expect(rightWithType("edit", at("write", { memberRight: "edit" }), agent)).toBe("edit");
    expect(rightWithType("manage", at("write", { memberRight: "manage" }), agent)).toBe("manage");
    expect(rightWithType("read", at("write", { kind: "mirrored" }), agent)).toBe("read");
    expect(rightWithType("read", at(null, { kind: "personal" }), agent)).toBe("read");
  });

  it("reads a personal space as suggest, as every space was before types said it", () => {
    expect(agentsIn({ type: null })).toBe("suggest");
    expect(agentsIn({ type: type({ agents: "read" }) })).toBe("read");
  });

  it("orders the three, so a change over MCP can tell a narrowing from a widening", () => {
    expect(widensReach("suggest", "write")).toBe(true);
    expect(widensReach("read", "suggest")).toBe(true);
    expect(widensReach("write", "read")).toBe(false);
    expect(widensReach("suggest", "suggest")).toBe(false);
  });
});
