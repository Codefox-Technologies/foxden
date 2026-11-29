import { describe, expect, it } from "vitest";
import messages from "../../messages/en.json";
import {
  arcticDataForDisplay,
  arcticDisplayText,
  arcticDisplayUrl,
  arcticMeetingLink,
  arcticMeetingLinkFromPayload,
  webhookKeyLabel,
  webhookPayloadForDisplay,
  webhookSourceLabel,
} from "./arctic-display";

describe("Arctic presentation compatibility", () => {
  it("maps hidden legacy source metadata to Arctic display copy", () => {
    expect(webhookSourceLabel("recall")).toBe("Arctic");
    expect(webhookSourceLabel("corsac_activity")).toBe("Corsac activity");
    expect(webhookKeyLabel("recall:mtg_1")).toBe("arctic:mtg_1");
    expect(arcticDisplayText("recall-meeting: Discovery")).toBe("Arctic meeting: Discovery");
  });

  it("presents old meeting links on the canonical host", () => {
    expect(arcticDisplayUrl("https://recall.codefox.ai/meetings/mtg_1")).toBe(
      "https://meet.codefox.ai/meetings/mtg_1",
    );
  });

  it("canonicalizes a debug copy without mutating persisted payload keys", () => {
    const payload = {
      recallMeetingId: "mtg_1",
      recallUrl: "https://recall.codefox.ai/meetings/mtg_1",
    };

    expect(webhookPayloadForDisplay(payload)).toEqual({
      arcticMeetingId: "mtg_1",
      arcticUrl: "https://meet.codefox.ai/meetings/mtg_1",
    });
    expect(payload).toHaveProperty("recallUrl");
  });

  it("canonicalizes legacy meeting metadata at MCP presentation boundaries", () => {
    const stored = {
      source: "recall",
      sourceDetail: "recall-meeting: Discovery",
      payload: {
        recallMeetingId: "mtg_1",
        recallUrl: "https://recall.codefox.ai/meetings/mtg_1",
      },
    };

    expect(arcticDataForDisplay(stored)).toEqual({
      source: "Arctic",
      sourceDetail: "Arctic meeting: Discovery",
      payload: {
        arcticMeetingId: "mtg_1",
        arcticUrl: "https://meet.codefox.ai/meetings/mtg_1",
      },
    });
    expect(stored.source).toBe("recall");
  });

  it("preserves Date values so timestamps serialise as ISO 8601, not {}", () => {
    // R1: Dates are `typeof "object"` with no enumerable keys, so the generic
    // object branch used to rewrite them to {}. Every MCP timestamp came back
    // empty. They must survive untouched and stringify to ISO 8601; genuine
    // nulls must stay null.
    const row = {
      occurredAt: new Date("2026-08-20T10:00:00.000Z"),
      createdAt: new Date("2026-08-20T09:00:00.000Z"),
      lostAt: null,
      title: "Discovery",
    };
    const displayed = arcticDataForDisplay(row) as Record<string, unknown>;
    expect(displayed.occurredAt).toBeInstanceOf(Date);
    expect(JSON.parse(JSON.stringify(displayed))).toEqual({
      occurredAt: "2026-08-20T10:00:00.000Z",
      createdAt: "2026-08-20T09:00:00.000Z",
      lostAt: null,
      title: "Discovery",
    });
  });

  it("keeps meeting report copy on the Arctic name", () => {
    const reportCopy = JSON.stringify(messages.reports);
    expect(reportCopy).toContain("Arctic");
    expect(reportCopy).not.toContain("Recall");
  });
});

describe("arcticMeetingLink", () => {
  const origin = "https://meet.example.com";
  it("opens a stored link on Arctic's own origin, and a legacy host mapped onto it", () => {
    expect(arcticMeetingLink({ url: "https://meet.example.com/?meeting=m1", id: "m1" }, origin)).toBe("https://meet.example.com/?meeting=m1");
    expect(arcticMeetingLink({ url: "https://recall.codefox.ai/?meeting=m1" }, "https://meet.codefox.ai")).toBe("https://meet.codefox.ai/?meeting=m1");
  });
  it("never renders a stored address from another origin or scheme; builds from the id instead", () => {
    expect(arcticMeetingLink({ url: "https://evil.example.net/x", id: "m 1" }, origin)).toBe("https://meet.example.com/?meeting=m%201");
    expect(arcticMeetingLink({ url: "javascript:alert(1)" }, origin)).toBeNull();
  });
  it("is null with no configured origin", () => {
    expect(arcticMeetingLink({ url: "https://meet.example.com/", id: "m1" }, null)).toBeNull();
  });
  it("reads a timeline payload only when Arctic filed it", () => {
    expect(arcticMeetingLinkFromPayload({ source: "recall", recallMeetingId: "m1" }, origin)).toBe("https://meet.example.com/?meeting=m1");
    expect(arcticMeetingLinkFromPayload({ source: "gmail-sync", recallMeetingId: "m1" }, origin)).toBeNull();
    expect(arcticMeetingLinkFromPayload(null, origin)).toBeNull();
  });
});
