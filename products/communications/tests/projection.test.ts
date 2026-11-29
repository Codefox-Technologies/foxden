import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, projectMessagePage, visitorAuthorName } from "@/lib/domain/projection";

describe("message projections", () => {
  it("removes internal notes before applying the visitor page limit", () => {
    const rows = [
      ...Array.from({ length: 100 }, (_, index) => ({
        id: `note-${index}`,
        kind: "note" as const,
        body: `private ${index}`,
        authorName: "Operator",
        agentAuthored: false,
        aiRunId: null, source: "culpeo" as const,
        createdAt: new Date(200 + index).toISOString(),
        cursorCreatedAt: new Date(200 + index).toISOString(),
        attachments: [],
      })),
      {
        id: "public-message",
        kind: "incoming" as const,
        body: "Visible to the visitor",
        authorName: "Visitor",
        agentAuthored: false,
        aiRunId: null, source: "culpeo" as const,
        createdAt: new Date(100).toISOString(),
        cursorCreatedAt: new Date(100).toISOString(),
        attachments: [],
      },
    ];

    expect(projectMessagePage(rows, "visitor", 100)).toEqual({
      messages: [{
        id: "public-message",
        kind: "incoming",
        body: "Visible to the visitor",
        authorName: "Visitor",
        agentAuthored: false,
        createdAt: new Date(100).toISOString(),
        attachments: [],
      }],
      olderCursor: null,
    });
  });

  it("keeps notes in staff projections and returns messages chronologically", () => {
    const rows = [
      { id: "2", kind: "note" as const, body: "Private", authorName: "Operator", agentAuthored: false, aiRunId: null, source: "culpeo" as const, createdAt: new Date(2).toISOString(), cursorCreatedAt: new Date(2).toISOString(), attachments: [] },
      { id: "1", kind: "incoming" as const, body: "Public", authorName: "Visitor", agentAuthored: false, aiRunId: null, source: "culpeo" as const, createdAt: new Date(1).toISOString(), cursorCreatedAt: new Date(1).toISOString(), attachments: [] },
    ];

    expect(projectMessagePage(rows, "staff", 100).messages.map((message) => message.id)).toEqual(["1", "2"]);
  });

  it("exposes the run behind an agent reply to staff only; the visitor projection carries nothing internal", () => {
    const rows = [
      { id: "agent-reply", kind: "outgoing" as const, body: "Weekdays.", authorName: "Desk", agentAuthored: true, aiRunId: "run-1", source: "culpeo" as const, createdAt: new Date(2).toISOString(), cursorCreatedAt: new Date(2).toISOString(), attachments: [] },
      { id: "handoff", kind: "outgoing" as const, body: "Passing you on.", authorName: "Desk", agentAuthored: true, aiRunId: null, source: "culpeo" as const, createdAt: new Date(1).toISOString(), cursorCreatedAt: new Date(1).toISOString(), attachments: [] },
    ];
    const staff = projectMessagePage(rows, "staff", 100).messages;
    expect(staff.map((message) => message.aiRunId)).toEqual([null, "run-1"]);
    const visitor = projectMessagePage(rows, "visitor", 100).messages;
    expect(visitor).toHaveLength(2);
    for (const message of visitor) {
      expect(message).not.toHaveProperty("aiRunId");
      expect(Object.keys(message).sort()).toEqual(["agentAuthored", "attachments", "authorName", "body", "createdAt", "id", "kind"]);
    }
  });

  it("shows a visitor the team, never an address, on a reply whose author has no name but their email", () => {
    const at = new Date(1).toISOString();
    const row = { agentAuthored: false, aiRunId: null, source: "culpeo" as const, createdAt: at, cursorCreatedAt: at, attachments: [] };
    const rows = [
      { ...row, id: "3", kind: "outgoing" as const, body: "Named", authorName: "Jane Doe" },
      { ...row, id: "2", kind: "outgoing" as const, body: "Hi", authorName: "jane.doe@school.example" },
      { ...row, id: "1", kind: "incoming" as const, body: "Hello", authorName: "visitor@example.test" },
    ];
    expect(projectMessagePage(rows, "visitor", 100).messages.map((message) => message.authorName))
      .toEqual(["visitor@example.test", "Support team", "Jane Doe"]);
    expect(projectMessagePage(rows, "staff", 100).messages.map((message) => message.authorName))
      .toEqual(["visitor@example.test", "jane.doe@school.example", "Jane Doe"]);
    expect(visitorAuthorName("  ")).toBe("Support team");
  });
});

describe("message cursors", () => {
  const UUID_A = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";

  it("round-trips the suite cursor", () => {
    const encoded = encodeCursor({ createdAt: "2026-08-18 12:34:56.789012+00", id: UUID_A });
    expect(decodeCursor(encoded)).toEqual({ createdAt: "2026-08-18 12:34:56.789012+00", id: UUID_A });
  });

  it("still reads a cursor minted before the suite one, rather than throwing", () => {
    // These moved from a local `{createdAt, id}` payload onto the suite's
    // `{k, id}`. A visitor scrolling across the deploy holds the old shape.
    const legacy = Buffer.from(JSON.stringify({ createdAt: "2026-08-18T12:34:56.789Z", id: UUID_A })).toString(
      "base64url",
    );
    expect(decodeCursor(legacy)).toEqual({ createdAt: "2026-08-18T12:34:56.789Z", id: UUID_A });
  });

  it("refuses a cursor whose id is not a message id, in either shape", () => {
    const legacy = Buffer.from(JSON.stringify({ createdAt: "2026-08-18T12:34:56.789Z", id: "42" })).toString(
      "base64url",
    );
    expect(() => decodeCursor(legacy)).toThrow();
    expect(() => decodeCursor("garbage")).toThrow();
  });
});
