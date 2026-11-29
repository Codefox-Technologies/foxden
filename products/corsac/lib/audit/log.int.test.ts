import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { auditEvents, documents } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { appendEvent, chainHead, genesisHash, verifyChain } from "./log";
import { and, eq } from "drizzle-orm";

async function makeDoc() {
  const id = newId("doc");
  await db.insert(documents).values({ id, kind: "document", title: "t" });
  return id;
}

describe("audit chain", () => {
  it("links from genesis and verifies", async () => {
    const doc = await makeDoc();
    const e1 = await appendEvent(db, { documentId: doc, type: "created", payload: { kind: "document" } });
    expect(e1.seq).toBe(1);
    await appendEvent(db, { documentId: doc, type: "completed", payload: {} });
    const head = await chainHead(db, doc);
    expect(head?.seq).toBe(2);
    expect(await verifyChain(db, doc)).toEqual({ ok: true });
  });

  it("genesis prev_hash is SHA-256 of the document id", async () => {
    const doc = await makeDoc();
    await appendEvent(db, { documentId: doc, type: "created", payload: { kind: "document" } });
    const [row] = await db.select().from(auditEvents).where(eq(auditEvents.documentId, doc));
    expect(row.prevHash).toBe(createHash("sha256").update(doc).digest("hex"));
    expect(row.prevHash).toBe(genesisHash(doc));
  });

  it("detects retroactive modification", async () => {
    const doc = await makeDoc();
    await appendEvent(db, { documentId: doc, type: "created", payload: { kind: "document" } });
    await appendEvent(db, { documentId: doc, type: "completed", payload: {} });
    await db.update(auditEvents)
      .set({ canonicalBytes: Buffer.from("{}") })
      .where(and(eq(auditEvents.documentId, doc), eq(auditEvents.seq, 1)));
    const v = await verifyChain(db, doc);
    expect(v).toEqual({ ok: false, brokenAtSeq: 1 });
  });

  it("strips undefined payload keys — canonical bytes stay valid JSON, identical to jsonb", async () => {
    const doc = await makeDoc();
    await appendEvent(db, { documentId: doc, type: "created", payload: { kind: "document" } });
    // recipient_completed carries an OPTIONAL finishTextVersion — an undefined
    // value must be stripped from the canonical bytes. (field_completed's value
    // is now required, so it can't demonstrate the strip.)
    await appendEvent(db, {
      documentId: doc,
      type: "recipient_completed",
      payload: { recipientId: "rcp_x", finishTextVersion: undefined },
    });
    const [row] = await db.select().from(auditEvents)
      .where(and(eq(auditEvents.documentId, doc), eq(auditEvents.seq, 2)));
    const parsed = JSON.parse(row.canonicalBytes.toString("utf8")); // throws if bytes are malformed
    expect(parsed.payload).toEqual({ recipientId: "rcp_x" });
    expect("finishTextVersion" in parsed.payload).toBe(false);
    expect(row.payload).toEqual(parsed.payload); // canonical bytes and jsonb agree
    expect(await verifyChain(db, doc)).toEqual({ ok: true });
  });

  it("two concurrent appends both land with distinct seqs", async () => {
    const doc = await makeDoc();
    await appendEvent(db, { documentId: doc, type: "created", payload: { kind: "document" } });
    const [a, b] = await Promise.all([
      appendEvent(db, { documentId: doc, type: "viewed", payload: { recipientId: "rcp_x" } }),
      appendEvent(db, { documentId: doc, type: "link_opened", payload: { recipientId: "rcp_y" } }),
    ]);
    expect(new Set([a.seq, b.seq]).size).toBe(2);
    expect(await verifyChain(db, doc)).toEqual({ ok: true });
  });
});
