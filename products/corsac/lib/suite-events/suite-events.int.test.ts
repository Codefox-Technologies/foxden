import { PDFDocument } from "@cantoo/pdf-lib";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({
  current: null as { origin: string; secret: string } | null,
}));
vi.mock("./config", () => ({ suiteEventsConfig: () => config.current }));

import { validateSuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import { acceptConsent, completeCeremony, insertField, loadCeremony, recordViewed } from "@/lib/ceremony/actions";
import { db } from "@/lib/db/client";
import { suiteEventOutbox } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient, type RecipientRow } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { emitSuiteEvent } from "./emit";
import { flushSuiteEvents, POSTED_RETENTION_MS, pruneSuiteEvents, suiteEventStore } from "./producer";

/**
 * The suite event outbox against real documents: the one completion chokepoint
 * writes exactly one row in its own transaction, nothing is written without
 * Admin, and the store/flush behave as the shared producer expects.
 */

const meta = { ip: "203.0.113.5", userAgent: "vitest" };
const CONNECTED = { origin: "https://admin.example", secret: "s".repeat(32) };
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

beforeEach(async () => {
  config.current = CONNECTED;
  await db.delete(suiteEventOutbox);
});
afterEach(async () => {
  await db.delete(suiteEventOutbox);
});

async function makeDoc(): Promise<string> {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  const { id } = await createDocument(db, {
    ownerId: null,
    title: "Suite event NDA",
    pdf: { bytes: Buffer.from(await pdf.save()), filename: "nda.pdf" },
  });
  return id;
}

let slot = 0;
async function addSigner(docId: string, name: string): Promise<RecipientRow> {
  const r = await addRecipient(db, docId, { name, email: `${name.toLowerCase()}-${docId}@x.com`, role: "signer" });
  await addField(db, docId, {
    recipientId: r.id, type: "signature", page: 1, x: 0.1, y: 0.05 + 0.06 * (slot++ % 15), w: 0.25, h: 0.05, required: true,
  });
  return r;
}

async function signThrough(r: RecipientRow): Promise<void> {
  const token = r.signingToken!;
  const state = await loadCeremony(db, token);
  await recordViewed(db, token, meta);
  await acceptConsent(db, token, meta);
  const own = state.kind === "active" ? state.fields.filter((f) => f.recipientId === r.id) : [];
  for (const f of own) await insertField(db, token, { fieldId: f.id, signaturePng: PNG_1PX, signatureMode: "type" }, meta);
  await completeCeremony(db, token, meta);
}

const outbox = () => db.select().from(suiteEventOutbox);

describe("suite events (corsac)", () => {
  it("1. completing a document emits exactly one valid corsac.document.completed, once", async () => {
    const docId = await makeDoc();
    const ada = await addSigner(docId, "Ada");
    const bob = await addSigner(docId, "Bob");
    await sendDocument(db, docId);
    await signThrough(ada);
    expect(await outbox()).toHaveLength(0); // not complete yet

    await signThrough(bob);
    const rows = await outbox();
    expect(rows).toHaveLength(1);
    const checked = validateSuiteEvent(rows[0].event);
    expect(checked.ok).toBe(true);
    expect(rows[0].event).toMatchObject({
      type: "corsac.document.completed",
      product: "corsac",
      subject: { documentId: docId },
      data: { recipientCount: 2 },
    });
    // No free text: the payload is ids and a count, and nothing else.
    const json = JSON.stringify(rows[0].event);
    expect(json).not.toContain("Suite event NDA");
    expect(json).not.toContain("Ada");
    expect(json).not.toContain("@x.com");
    expect(rows[0].postedAt).toBeNull();

    // Completing again (a replayed submit) emits nothing more.
    expect((await completeCeremony(db, bob.signingToken!, meta)).already).toBe(true);
    expect(await outbox()).toHaveLength(1);
  });

  it("2. emits nothing when Admin is not connected", async () => {
    config.current = null;
    const docId = await makeDoc();
    const ada = await addSigner(docId, "Ada");
    await sendDocument(db, docId);
    await signThrough(ada);
    expect(await outbox()).toHaveLength(0);
  });

  it("3. a rolled-back transaction leaves no row", async () => {
    await expect(
      db.transaction(async (tx) => {
        await emitSuiteEvent(tx, {
          type: "corsac.document.completed",
          subject: { documentId: "doc_rollback1" },
          data: { recipientCount: 1 },
        });
        expect(await tx.select().from(suiteEventOutbox)).toHaveLength(1);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await outbox()).toHaveLength(0);
  });

  it("4. the store reads FIFO unposted rows, records failures, marks posted, and prunes after a day", async () => {
    const store = suiteEventStore(db);
    for (const n of [1, 2, 3]) {
      await emitSuiteEvent(db, {
        type: "corsac.document.completed",
        subject: { documentId: `doc_fifo${n}` },
        data: { recipientCount: n },
      });
    }
    const pending = await store.readPending(2);
    expect(pending).toHaveLength(2);
    expect((pending[0].event.subject as { documentId: string }).documentId).toBe("doc_fifo1");

    await store.recordFailure([pending[0].id], "admin returned 500");
    await store.recordFailure([pending[0].id], "admin returned 500");
    const [failed] = await db.select().from(suiteEventOutbox).where(eq(suiteEventOutbox.id, pending[0].id));
    expect(failed.attempts).toBe(2);
    expect(failed.lastError).toBe("admin returned 500");

    await store.markPosted(pending.map((p) => p.id));
    expect(await store.readPending(10)).toHaveLength(1);

    const now = new Date();
    await db
      .update(suiteEventOutbox)
      .set({ postedAt: new Date(now.getTime() - POSTED_RETENTION_MS - 1000) })
      .where(eq(suiteEventOutbox.id, pending[0].id));
    await pruneSuiteEvents(db, now);
    expect(await outbox()).toHaveLength(2); // the stale posted row is gone, the fresh posted + unposted stay
  });

  it("5. flush posts a signed batch to Admin and marks the rows posted", async () => {
    await emitSuiteEvent(db, {
      type: "corsac.document.completed",
      subject: { documentId: "doc_flush1" },
      data: { recipientCount: 1 },
    });
    const calls: Array<{ url: string; body: string }> = [];
    const fetchImpl = (async (url: string, init: { body: string }) => {
      calls.push({ url, body: init.body });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const result = await flushSuiteEvents({ dbx: db, fetchImpl });
    expect(result).toEqual({ posted: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://admin.example/api/events");
    expect(JSON.parse(calls[0].body).events).toHaveLength(1);
    expect((await outbox())[0].postedAt).not.toBeNull();

    config.current = null;
    expect(await flushSuiteEvents({ dbx: db, fetchImpl })).toBeNull();
  });
});
