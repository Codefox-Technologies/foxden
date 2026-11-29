import { describe, it, expect } from "vitest";
import { hydrateAttendeesFromUsers, isOrgEmail, nameFromEmail, type UserRow } from "./attendees";
import type { InvitedAttendee } from "./types";

describe("isOrgEmail", () => {
  it("matches when the domain is exact (case-insensitive both sides)", () => {
    expect(isOrgEmail("zoltan@codefox.ai", "codefox.ai")).toBe(true);
    expect(isOrgEmail("Zoltan@Codefox.AI", "codefox.ai")).toBe(true);
    expect(isOrgEmail("zoltan@codefox.ai", "CODEFOX.AI")).toBe(true);
  });

  it("rejects a foreign domain", () => {
    expect(isOrgEmail("guest@example.com", "codefox.ai")).toBe(false);
  });

  it("does not treat a suffix as a match (no `foocodefox.ai`)", () => {
    // Without the leading `@` guard, `.endsWith("codefox.ai")` would let a
    // deceptive domain sneak in as an in-org member.
    expect(isOrgEmail("evil@notcodefox.ai", "codefox.ai")).toBe(false);
    expect(isOrgEmail("zoltancodefox.ai@evil.com", "codefox.ai")).toBe(false);
  });

  it("returns false on empty inputs rather than throwing", () => {
    expect(isOrgEmail("", "codefox.ai")).toBe(false);
    expect(isOrgEmail("zoltan@codefox.ai", "")).toBe(false);
  });
});

describe("hydrateAttendeesFromUsers", () => {
  const rows: UserRow[] = [
    { id: "u_1", email: "zoltan@codefox.ai", name: "Zoltan Lund", image: "https://cdn/zol.jpg" },
    { id: "u_2", email: "sam@codefox.ai", name: null, image: null },
  ];

  it("fills userId + image from a matching users row", () => {
    const input: InvitedAttendee[] = [
      { email: "zoltan@codefox.ai", responseStatus: "accepted", isOrgMember: true },
    ];
    const [a] = hydrateAttendeesFromUsers(input, rows);
    expect(a.userId).toBe("u_1");
    expect(a.image).toBe("https://cdn/zol.jpg");
    // No calendar-supplied displayName → we accept the users row's name.
    expect(a.displayName).toBe("Zoltan Lund");
  });

  it("never overwrites a calendar-supplied displayName", () => {
    const input: InvitedAttendee[] = [
      {
        email: "zoltan@codefox.ai",
        displayName: "Zoltan (from cal)",
        responseStatus: "accepted",
        isOrgMember: true,
      },
    ];
    const [a] = hydrateAttendeesFromUsers(input, rows);
    expect(a.displayName).toBe("Zoltan (from cal)");
    expect(a.userId).toBe("u_1"); // userId is still filled
  });

  it("passes through attendees whose email isn't in users", () => {
    const input: InvitedAttendee[] = [
      { email: "unknown@example.com", responseStatus: "accepted", isOrgMember: false },
    ];
    const [a] = hydrateAttendeesFromUsers(input, rows);
    expect(a).toEqual(input[0]);
    // Object identity preserved when no hit — no defensive spread on the miss path.
    expect(a).toBe(input[0]);
  });

  it("matches email lookups case-insensitively", () => {
    const input: InvitedAttendee[] = [
      { email: "ZOLTAN@CODEFOX.AI", responseStatus: "accepted", isOrgMember: true },
    ];
    const [a] = hydrateAttendeesFromUsers(input, rows);
    expect(a.userId).toBe("u_1");
  });

  it("does not clobber a pre-existing userId (idempotent on re-hydration)", () => {
    const input: InvitedAttendee[] = [
      {
        email: "zoltan@codefox.ai",
        userId: "u_pre_seeded",
        responseStatus: "accepted",
        isOrgMember: true,
      },
    ];
    const [a] = hydrateAttendeesFromUsers(input, rows);
    expect(a.userId).toBe("u_pre_seeded");
  });

  it("short-circuits when either side is empty (no allocations)", () => {
    const attendees: InvitedAttendee[] = [
      { email: "a@b.com", responseStatus: "accepted", isOrgMember: false },
    ];
    expect(hydrateAttendeesFromUsers(attendees, [])).toBe(attendees);
    expect(hydrateAttendeesFromUsers([], rows)).toEqual([]);
  });
});

describe("nameFromEmail", () => {
  it("title-cases dotted local parts into first/last words", () => {
    expect(nameFromEmail("john.smith@example.com")).toBe("John Smith");
  });

  it("handles underscores, hyphens, and plus tags as separators", () => {
    expect(nameFromEmail("mary_jane-watson@example.com")).toBe("Mary Jane Watson");
    expect(nameFromEmail("sam+calendar@example.com")).toBe("Sam Calendar");
  });

  it("single-word locals become one capitalized word", () => {
    expect(nameFromEmail("ty@codefox.ai")).toBe("Ty");
  });

  it("normalizes shouty locals to title case", () => {
    expect(nameFromEmail("JOHN.SMITH@example.com")).toBe("John Smith");
  });

  it("keeps digits inside words", () => {
    expect(nameFromEmail("dev2@example.com")).toBe("Dev2");
  });

  it("falls back to the input when the local part is empty", () => {
    expect(nameFromEmail("@example.com")).toBe("@example.com");
  });
});
