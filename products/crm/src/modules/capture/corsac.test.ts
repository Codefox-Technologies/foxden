import { describe, expect, it } from "vitest";
import { buildDocumentCompleted } from "@codefox/shared/contracts/events.ts";
import {
  corsacDocumentIdempotencyKey,
  parseCorsacDocument,
  renderCorsacBody,
} from "./corsac-document";

/**
 * Corsac Sign → Fennec, the receiving half.
 *
 * The bridge that carries "the SOW came back signed" — the one cross-product
 * fact this estate cares most about and had no channel for until now.
 */

const sealed = {
  orgId: "org_codefox_ai",
  app: "corsac" as const,
  objectId: "art_9f2c",
  filename: "SOW - Meridian (signed).pdf",
  contentType: "application/pdf",
  bytes: 184_221,
  sha256: "c".repeat(64),
  href: "https://sign.codefox.ai/api/files/art_9f2c",
};

const event = (over: Record<string, unknown> = {}) =>
  buildDocumentCompleted({
    orgId: "org_codefox_ai",
    documentId: "doc_abc",
    title: "SOW - Meridian Trading",
    sourceUrl: "https://sign.codefox.ai/documents/doc_abc",
    signers: [
      { email: "zoltan@codefox.ai", name: "Zoltan", signedAt: "2026-08-24T09:00:00.000Z" },
      { email: "omar@meridian-trading.ae", name: "Omar", signedAt: "2026-08-24T10:00:00.000Z" },
    ],
    completedAt: "2026-08-24T10:00:00.000Z",
    sealed,
    verifyUrl: "https://sign.codefox.ai/verify/vtok_1",
    emittedAt: "2026-08-24T10:00:05.000Z",
    ...over,
  });

describe("the Corsac bridge", () => {
  it("accepts what the shared sender actually builds", () => {
    const parsed = parseCorsacDocument(event());
    expect(parsed.id).toBe("doc_abc");
    expect(parsed.signers).toHaveLength(2);
    expect(parsed.sealed?.objectId).toBe("art_9f2c");
  });

  it("keys idempotency off the SIGNED body, never a client header", () => {
    expect(corsacDocumentIdempotencyKey(event() as unknown as Record<string, unknown>)).toBe(
      "corsac:doc_abc",
    );
    expect(corsacDocumentIdempotencyKey({})).toBeNull();
  });

  it("accepts an event whose seal has not landed yet", () => {
    // The event is about the signatures; a consumer must not block on the
    // artifact, and the activity simply offers no PDF until a later one does.
    expect(parseCorsacDocument(event({ sealed: null })).sealed).toBeNull();
  });

  it("refuses a payload that is not this contract", () => {
    expect(() => parseCorsacDocument({ type: "document.completed" })).toThrow();
  });

  it("puts links in the activity body and never bytes or tokens", () => {
    const body = renderCorsacBody(parseCorsacDocument(event()));
    expect(body).toContain("omar@meridian-trading.ae");
    expect(body).toContain("https://sign.codefox.ai/verify/vtok_1");
    // The ref's href is a location the browser can't use without Fennec's
    // credential — it must not be offered to a human as if it were a link.
    expect(body).not.toContain("/api/files/");
  });

  it("carries the sealed PDF as a reference, never as content", () => {
    const parsed = parseCorsacDocument(event());
    expect(Object.keys(parsed.sealed ?? {}).sort()).toEqual([
      "app",
      "bytes",
      "contentType",
      "filename",
      "href",
      "objectId",
      "orgId",
      "sha256",
    ]);
  });
});
