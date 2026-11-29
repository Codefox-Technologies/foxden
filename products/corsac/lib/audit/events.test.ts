import { describe, expect, it } from "vitest";
import { EVENT_TYPES, type EventType, eventPayloadSchemas } from "./events";

describe("event catalog", () => {
  it("covers the spec §7 catalog exactly", () => {
    expect(EVENT_TYPES).toContain("recipient_updated");
    expect(EVENT_TYPES).toContain("timestamp_failed");
    expect(EVENT_TYPES).toContain("email_suppressed");
    expect(EVENT_TYPES).toHaveLength(36);
  });
  it("declined requires a reason", () => {
    expect(() => eventPayloadSchemas.declined.parse({})).toThrow();
    expect(eventPayloadSchemas.declined.parse({ reason: "price" })).toBeTruthy();
  });
  it("every schema rejects unknown keys (strict — payloads are hashed evidence)", () => {
    // One VALID payload per type, so the only reason `valid + smuggled` can
    // fail is the unknown key. Typed as a full record: adding an event type
    // without covering it here is a compile error.
    const contact = { name: "A", email: "a@x.com" };
    const valid: Record<EventType, Record<string, unknown>> = {
      created: { kind: "document" },
      sent: { recipientId: "r", email: "a@x.com" },
      email_accepted: { recipientId: "r", emailType: "invite" },
      email_delivered: { recipientId: "r", emailType: "invite" },
      email_bounced: { recipientId: "r", emailType: "invite" },
      email_suppressed: { recipientId: "r", emailType: "invite", reason: "test_mode" },
      link_opened: { recipientId: "r" },
      viewed: { recipientId: "r" },
      consent_accepted: { recipientId: "r", consentTextVersion: 1 },
      otp_requested: { subject: "a@x.com" },
      otp_verified: { subject: "a@x.com" },
      otp_failed: { subject: "a@x.com", attempts: 3 },
      recipient_authenticated: { recipientId: "r", method: "access_code" },
      access_code_failed: { recipientId: "r", attempts: 5 },
      access_code_set: { recipientId: "r", reset: false },
      signature_adopted: { recipientId: "r", mode: "type" },
      signature_reused: {
        recipientId: "r",
        mode: "draw",
        pngSha256: "a".repeat(64),
        savedAt: "2026-08-23T12:00:00.000Z",
        consentTextVersion: 1,
      },
      signature_remembered: { recipientId: "r", consentTextVersion: 1, pngSha256: "b".repeat(64) },
      signature_forgotten: { recipientId: "r" },
      handoff_captured: {
        recipientId: "r",
        handoffId: "hof_1",
        pngSha256: "c".repeat(64),
        capturedAt: "2026-08-23T12:00:00.000Z",
        capturedIp: null,
        capturedUserAgent: null,
      },
      handoff_discarded: { recipientId: "r", handoffId: "hof_1", pngSha256: "d".repeat(64) },
      field_completed: { recipientId: "r", fieldId: "f", fieldType: "signature", value: "sig-key" },
      field_cleared: { recipientId: "r", fieldId: "f" },
      recipient_completed: { recipientId: "r" },
      recipient_approved: { recipientId: "r" },
      recipient_acknowledged: { recipientId: "r" },
      recipient_updated: { before: contact, after: { ...contact, email: "b@x.com" } },
      recipient_delegated: {
        recipientId: "r",
        from: contact,
        to: { ...contact, email: "b@x.com" },
        reason: "On leave",
      },
      declined: { reason: "price" },
      reminder_sent: { recipientId: "r", reminderNumber: 1 },
      voided: {},
      expired: {},
      completed: {},
      sealed: { revision: 1, sha256: "ab", kind: "terminal", preSealSha256: "cd" },
      timestamped: { revision: 1, sha256: "ab", tsaUrl: "https://tsa" },
      timestamp_failed: { tsaUrls: ["https://tsa"], error: "down" },
    };
    for (const type of EVENT_TYPES) {
      expect(eventPayloadSchemas[type].parse(valid[type]), `${type} valid payload`).toBeTruthy();
      expect(
        () => eventPayloadSchemas[type].parse({ ...valid[type], smuggled: "x" }),
        `${type} accepted an unknown key`,
      ).toThrow();
    }
    // Nested objects are strict too: an unknown key inside a contact throws.
    expect(() =>
      eventPayloadSchemas.recipient_updated.parse({
        before: { ...contact, smuggled: "x" },
        after: contact,
      }),
    ).toThrow();
  });
  it("sealed requires preSealSha256; recipient_completed carries an optional finishTextVersion", () => {
    expect(() =>
      eventPayloadSchemas.sealed.parse({ revision: 1, sha256: "ab", kind: "terminal" }),
    ).toThrow();
    expect(
      eventPayloadSchemas.recipient_completed.parse({ recipientId: "r", finishTextVersion: 1 }),
    ).toBeTruthy();
    expect(() =>
      eventPayloadSchemas.recipient_completed.parse({ recipientId: "r", finishTextVersion: 1.5 }),
    ).toThrow();
  });
  it("a saved signature's events say how the mailbox was proved; older events carry nothing", () => {
    const remembered = { recipientId: "r", consentTextVersion: 1, pngSha256: "b".repeat(64) };
    expect(eventPayloadSchemas.signature_remembered.parse(remembered)).toBeTruthy();
    for (const provedBy of ["code", "account"]) {
      expect(eventPayloadSchemas.signature_remembered.parse({ ...remembered, provedBy })).toBeTruthy();
    }
    expect(() =>
      eventPayloadSchemas.signature_remembered.parse({ ...remembered, provedBy: "link" }),
    ).toThrow();
  });
  it("a reused mark may have been made from a photo (0041)", () => {
    const reused = {
      recipientId: "r", pngSha256: "a".repeat(64), savedAt: "2026-11-11T12:00:00.000Z", consentTextVersion: 1,
    };
    expect(eventPayloadSchemas.signature_reused.parse({ ...reused, mode: "upload" })).toBeTruthy();
    expect(() => eventPayloadSchemas.signature_reused.parse({ ...reused, mode: "saved" })).toThrow();
  });
  it("a saved mark's events name its kind once initials are kept; none means a signature", () => {
    expect(eventPayloadSchemas.signature_forgotten.parse({ recipientId: "r" })).toBeTruthy();
    expect(eventPayloadSchemas.signature_forgotten.parse({ recipientId: "r", kind: "initials" })).toBeTruthy();
    expect(() => eventPayloadSchemas.signature_forgotten.parse({ recipientId: "r", kind: "stamp" })).toThrow();
  });
  it("email_suppressed: recipientId optional, reason restricted to test_mode/bounced", () => {
    expect(
      eventPayloadSchemas.email_suppressed.parse({ emailType: "otp_code", reason: "bounced" }),
    ).toBeTruthy();
    expect(() =>
      eventPayloadSchemas.email_suppressed.parse({ emailType: "invite", reason: "spam" }),
    ).toThrow();
    expect(() => eventPayloadSchemas.email_suppressed.parse({ reason: "test_mode" })).toThrow();
  });
  it("recipient_updated requires before/after", () => {
    expect(
      eventPayloadSchemas.recipient_updated.parse({
        before: { name: "A", email: "a@x.com" },
        after: { name: "A", email: "b@x.com" },
      }),
    ).toBeTruthy();
  });
  it("recipient_delegated needs from, to and a reason, and nothing else", () => {
    const contact = { name: "A", email: "a@x.com" };
    const ok = { recipientId: "r", from: contact, to: { ...contact, email: "b@x.com" }, reason: "On leave" };
    expect(eventPayloadSchemas.recipient_delegated.parse(ok)).toBeTruthy();
    expect(() => eventPayloadSchemas.recipient_delegated.parse({ ...ok, reason: "" })).toThrow();
    expect(() => eventPayloadSchemas.recipient_delegated.parse({ ...ok, extra: 1 })).toThrow();
    const { to: _to, ...noTo } = ok;
    expect(() => eventPayloadSchemas.recipient_delegated.parse(noTo)).toThrow();
  });
});
