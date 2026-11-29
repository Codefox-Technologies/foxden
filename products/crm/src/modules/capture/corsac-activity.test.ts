import { describe, expect, it } from "vitest";
import {
  corsacActivityIdempotencyKey,
  corsacRecipientEventSchema,
  processCorsacActivity,
  viewEventsOf,
} from "./corsac-activity";

/**
 * The body exactly as Corsac builds it: `emitWebhookEvent` spreads
 * `{ event, timestamp, documentId, title, test_mode? }` and `markViewed` adds
 * `{ recipientId, name, email }` (products/corsac/lib/webhooks/emit.ts,
 * lib/ceremony/guards.ts). Flat — there is no envelope.
 */
function viewed(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event: "recipient.viewed",
    timestamp: "2026-09-15T14:22:10.441Z",
    documentId: "doc_7S8QzDBoMFZ04MA2",
    title: "Mutual NDA — Acme",
    recipientId: "rcp_matthew",
    name: "Matthew Adams",
    email: "matthew@acme.co.za",
    ...over,
  };
}

describe("corsacActivityIdempotencyKey", () => {
  it("keys a view on the document and the recipient — Corsac's own once-per-recipient promise", () => {
    expect(corsacActivityIdempotencyKey(viewed())).toBe("corsac-view:doc_7S8QzDBoMFZ04MA2:rcp_matthew");
  });

  it("gives a retry, and a second view with a new timestamp, the same key", () => {
    expect(corsacActivityIdempotencyKey(viewed({ timestamp: "2026-09-15T16:00:00.000Z" }))).toBe(
      corsacActivityIdempotencyKey(viewed()),
    );
  });

  it("refuses a view that names no recipient, since it could never be told apart from another", () => {
    expect(corsacActivityIdempotencyKey(viewed({ recipientId: undefined }))).toBeNull();
    expect(corsacActivityIdempotencyKey(viewed({ recipientId: "" }))).toBeNull();
  });

  it("refuses a body with no event or no document", () => {
    expect(corsacActivityIdempotencyKey(viewed({ event: undefined }))).toBeNull();
    expect(corsacActivityIdempotencyKey(viewed({ documentId: undefined }))).toBeNull();
  });

  it("keys a signature on the document and the recipient — the row the pop-up's 'still unsigned?' check reads", () => {
    expect(corsacActivityIdempotencyKey(viewed({ event: "recipient.signed" }))).toBe(
      "corsac-recipient.signed:doc_7S8QzDBoMFZ04MA2:rcp_matthew",
    );
  });

  it("stores another event under its own key, so a mis-subscription is skipped rather than retried for hours", () => {
    expect(
      corsacActivityIdempotencyKey({ event: "document.completed", documentId: "doc_x", title: "t" }),
    ).toBe("corsac-document.completed:doc_x:document");
  });

  it("never lands in the suite rail's namespace", () => {
    // The existing receiver keys `corsac:<id>` in source `corsac`; a view is in
    // another source AND another prefix, so neither can swallow the other.
    expect(corsacActivityIdempotencyKey(viewed())).not.toMatch(/^corsac:/);
  });
});

describe("corsacRecipientEventSchema", () => {
  it("reads the body Corsac sends", () => {
    const v = corsacRecipientEventSchema.parse(viewed());
    expect(v).toMatchObject({ documentId: "doc_7S8QzDBoMFZ04MA2", recipientId: "rcp_matthew", name: "Matthew Adams" });
    expect(v.test_mode).toBeUndefined();
  });

  it("reads a signature, which `completeCeremony` sends in the same flat shape", () => {
    expect(corsacRecipientEventSchema.parse(viewed({ event: "recipient.signed" }))).toMatchObject({
      event: "recipient.signed",
      recipientId: "rcp_matthew",
    });
  });

  it("carries test_mode when the document is a test", () => {
    expect(corsacRecipientEventSchema.parse(viewed({ test_mode: true })).test_mode).toBe(true);
  });

  it("refuses a timestamp that is not an instant", () => {
    expect(() => corsacRecipientEventSchema.parse(viewed({ timestamp: "yesterday" }))).toThrow();
  });
});

describe("processCorsacActivity", () => {
  const tx = {} as never;

  it("drops a test document before anything is looked up — a view or a signature", async () => {
    await expect(processCorsacActivity(tx, viewed({ test_mode: true }))).resolves.toEqual({
      skipped: "test document",
    });
    await expect(processCorsacActivity(tx, viewed({ event: "recipient.signed", test_mode: true }))).resolves.toEqual({
      skipped: "test document",
    });
  });

  /** A transaction whose paper lookup finds `papers`, and which records the jobs it is asked to queue. */
  const withPapers = (papers: Array<{ id: string; kind: string }>) => {
    const jobs: Array<Record<string, unknown>> = [];
    const lookup = { from: () => lookup, where: () => lookup, limit: async () => papers };
    const tx = {
      select: () => lookup,
      insert: () => ({ values: (row: Record<string, unknown>) => (jobs.push(row), { onConflictDoNothing: () => ({ returning: async () => [{ id: "job_1" }] }) }) }),
    };
    return { tx: tx as never, jobs };
  };

  it("skips an event it does not act on, and says which", async () => {
    await expect(processCorsacActivity(withPapers([]).tx, viewed({ event: "document.sent" }))).resolves.toEqual({
      skipped: "not a view or a signature (document.sent)",
    });
  });

  // Bastian: "it's reporting 0 NDAs sent this week but I have sent 1".
  it("has Fennec's own paper read again from Corsac when Corsac says anything about it", async () => {
    const { tx: paperTx, jobs } = withPapers([{ id: "ppr_1", kind: "nda" }]);
    await expect(processCorsacActivity(paperTx, viewed({ event: "document.sent", recipientId: undefined }))).resolves.toEqual({
      skipped: "document.sent: Fennec's NDA is read again from Corsac",
    });
    expect(jobs).toEqual([expect.objectContaining({ kind: "paper.sync", payload: { paperId: "ppr_1" }, idempotencyKey: "paper-sync:ppr_1:document.sent:" })]);
  });
});

describe("viewEventsOf", () => {
  const doc = (recipients: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) =>
    ({ id: "doc_1", title: "Mutual NDA", recipients, ...extra }) as never;
  const signer = (id: string, viewedAt?: string | null) => ({ id, name: id, email: `${id}@x.co`, role: "signer", viewedAt });

  it("rebuilds one view per signer who opened it, at Corsac's own time", () => {
    const events = viewEventsOf(doc([signer("a", "2026-11-25T10:00:00Z"), signer("b", null), signer("c")]));
    expect(events).toEqual([
      {
        event: "recipient.viewed",
        timestamp: "2026-11-25T10:00:00.000Z",
        documentId: "doc_1",
        title: "Mutual NDA",
        recipientId: "a",
        name: "a",
        email: "a@x.co",
      },
    ]);
  });

  it("ignores a cc and a test document", () => {
    expect(viewEventsOf(doc([{ ...signer("a", "2026-11-25T10:00:00Z"), role: "cc" }]))).toEqual([]);
    expect(viewEventsOf(doc([signer("a", "2026-11-25T10:00:00Z")], { testMode: true }))).toEqual([]);
  });
});
