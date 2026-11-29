import { describe, expect, it } from "vitest";
import { fennecMeetingLink } from "@/lib/fennec-link";

const summary = { tldr: "x", decisions: [], actionItems: [], topics: [] };
const org = { id: "m_abc-123", summary, visibility: "org" as const };

describe("fennecMeetingLink", () => {
  it("builds the find link on Fennec's origin", () => {
    expect(fennecMeetingLink({ origin: "https://crm.example.com", meeting: org })).toBe(
      "https://crm.example.com/from/arctic/meetings/m_abc-123",
    );
  });
  it("tolerates a trailing slash on the origin", () => {
    expect(fennecMeetingLink({ origin: "https://crm.example.com/", meeting: org })).toBe(
      "https://crm.example.com/from/arctic/meetings/m_abc-123",
    );
  });
  it("is null without an origin", () => {
    expect(fennecMeetingLink({ origin: null, meeting: org })).toBeNull();
    expect(fennecMeetingLink({ origin: undefined, meeting: org })).toBeNull();
  });
  it("is null for an id the path function refuses", () => {
    expect(fennecMeetingLink({ origin: "https://crm.example.com", meeting: { ...org, id: "../x" } })).toBeNull();
  });
  it("is null for a meeting Arctic would not send", () => {
    expect(fennecMeetingLink({ origin: "https://crm.example.com", meeting: { ...org, summary: null } })).toBeNull();
    expect(fennecMeetingLink({ origin: "https://crm.example.com", meeting: { ...org, visibility: "private" } })).toBeNull();
  });
  it("offers a private meeting only while the scoped export is on", () => {
    const priv = { ...org, visibility: "private" as const };
    expect(fennecMeetingLink({ origin: "https://crm.example.com", meeting: priv, scoped: true })).toBe(
      "https://crm.example.com/from/arctic/meetings/m_abc-123",
    );
  });
});
