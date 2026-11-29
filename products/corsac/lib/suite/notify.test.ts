import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The suite rail's `document.completed`, as the `suite.notify` job builds it.
 *
 * Fennec recognises a hand-made SOW by `templateId` and must treat a test
 * document as nothing at all (play 18). Both facts live only on the document
 * row, so what matters is that the job reads them and the event carries them —
 * a dropped column would send every test SOW out looking like a signature.
 */

const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const handlers = vi.hoisted(() => new Map<string, (payload: Record<string, unknown>) => Promise<void>>());
const reads = vi.hoisted(() => ({ docFields: [] as string[], doc: null as Record<string, unknown> | null }));

vi.mock("@/lib/config/env", () => ({
  env: () => ({ BASE_URL: "https://sign.test.invalid" }),
  allowedEmailDomains: () => ["codefox.test"],
  suiteEventDestination: () => ({ url: "https://crm.test.invalid/api/webhooks/corsac", secret: "s".repeat(32) }),
}));
vi.mock("@/lib/jobs/service", () => ({ enqueueJob: vi.fn() }));
// Which documents may go at all is `leak.int.test.ts`'s, on a real database; these are about what one that goes carries.
vi.mock("./may-leave", () => ({ fennecMayHave: async () => true }));
// Waiting for the timestamp and naming its revision is `leak.int.test.ts`'s too: here the sealed copy is the last.
vi.mock("@/lib/seal/final", () => ({
  TIMESTAMP_RECHECK_MS: 120_000,
  timestampComing: async () => false,
  finalArtifact: async (_db: unknown, _id: string, given: unknown) => given,
}));
vi.mock("@/lib/jobs/handlers", () => ({
  registerHandler: (kind: string, fn: (payload: Record<string, unknown>) => Promise<void>) => handlers.set(kind, fn),
}));
vi.mock("@codefox/shared/contracts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@codefox/shared/contracts")>()),
  deliverEvent: async ({ event }: { event: Record<string, unknown> }) => {
    sent.push(event);
    return { status: "delivered" };
  },
}));
// One fake for both reads the job makes: the document (`.limit`) and its
// recipients (awaited straight after `.where`).
vi.mock("@/lib/db/client", () => ({
  db: {
    select: (fields: Record<string, unknown>) => {
      const isDoc = "verificationToken" in fields;
      if (isDoc) reads.docFields = Object.keys(fields);
      return {
        from: () => ({
          where: () => ({
            limit: async () => (reads.doc ? [reads.doc] : []),
            then: (resolve: (rows: unknown[]) => void) =>
              resolve([
                { name: "Matthew Adams", email: "matthew@acme.test", role: "signer", signedAt: new Date("2026-09-15T13:05:00Z") },
                { name: "Finance", email: "finance@acme.test", role: "cc", signedAt: null },
              ]),
          }),
        }),
      };
    },
  },
}));

import { registerSuiteHandlers } from "./notify";

describe("suite.notify → document.completed", () => {
  beforeEach(() => {
    sent.length = 0;
    handlers.clear();
    registerSuiteHandlers();
  });

  const run = (doc: Record<string, unknown>) => {
    reads.doc = { id: "doc_sow1", title: "Statement of Work — Acme", completedAt: new Date("2026-09-15T13:05:00Z"), verificationToken: null, ...doc };
    return handlers.get("suite.notify")!({ documentId: "doc_sow1", artifactId: "art_1", sha256: "a".repeat(64), bytes: 1000 });
  };

  it("reads the template and the test flag off the document", async () => {
    await run({ templateId: "doc_tplsow", testMode: false });
    expect(reads.docFields).toEqual(expect.arrayContaining(["templateId", "testMode"]));
  });

  it("carries which template the document came from", async () => {
    await run({ templateId: "doc_tplsow", testMode: false });
    expect(sent[0]).toMatchObject({ type: "document.completed", id: "doc_sow1", templateId: "doc_tplsow", testMode: false });
    expect(sent[0]!.signers).toEqual([{ email: "matthew@acme.test", name: "Matthew Adams", signedAt: "2026-09-15T13:05:00.000Z" }]);
  });

  it("says a test document is a test, so a receiver can treat it as nothing", async () => {
    await run({ templateId: "doc_tplsow", testMode: true });
    expect(sent[0]).toMatchObject({ testMode: true });
  });

  it("an upload has no template", async () => {
    await run({ templateId: null, testMode: false });
    expect(sent[0]).toMatchObject({ templateId: null });
  });
});
