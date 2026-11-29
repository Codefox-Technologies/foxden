import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "./client";
import { documents, auditEvents, chainAnchors } from "./schema";
import { newToken } from "@codefox/shared/auth/tokens.ts";
import { newId } from "@/lib/ids";

describe("schema 0001", () => {
  it("inserts a document and enforces (document_id, seq) uniqueness on audit_events", async () => {
    const id = newId("doc");
    await db.insert(documents).values({ id, kind: "document", title: "t", ownerId: null });
    const ev = {
      id: newId("evt"), documentId: id, seq: 1, type: "created",
      canonicalBytes: Buffer.from("{}"), payload: {}, prevHash: "00", eventHash: "01",
      actorName: null, actorEmail: null, authMethod: null, ip: null, userAgent: null,
    };
    await db.insert(auditEvents).values(ev);
    // drizzle 0.44 wraps DB errors in DrizzleQueryError ("Failed query: ...")
    // with the postgres unique-violation as `cause` — match the whole chain.
    await expect(
      db.insert(auditEvents).values({ ...ev, id: newId("evt") }),
    ).rejects.toSatisfy((e: Error) =>
      /duplicate key|unique/i.test(`${e.message} ${e.cause ?? ""}`),
    );
  });
});

describe("schema 0003", () => {
  it("stores the sealing columns and enforces (document_id, seq) uniqueness on chain_anchors", async () => {
    const id = newId("doc");
    await db.insert(documents).values({
      id, kind: "document", title: "t", ownerId: null,
      verificationToken: newToken(), certificateFileKey: `certificates/${id}.pdf`,
    });
    const [doc] = await db.select().from(documents).where(eq(documents.id, id));
    expect(doc.finishTextVersion).toBe(1); // DB default

    const anchor = {
      id: newToken(), documentId: id, seq: 4, headHash: "ab".repeat(32),
      tsaUrl: "http://timestamp.digicert.com", tst: Buffer.from("tst-der"),
    };
    await db.insert(chainAnchors).values(anchor);
    const [stored] = await db.select().from(chainAnchors).where(eq(chainAnchors.id, anchor.id));
    expect(stored.tst.equals(anchor.tst)).toBe(true); // bytea round-trip
    await expect(
      db.insert(chainAnchors).values({ ...anchor, id: newToken() }),
    ).rejects.toSatisfy((e: Error) =>
      /duplicate key|unique/i.test(`${e.message} ${e.cause ?? ""}`),
    );
  });

  it("rejects a duplicate verification_token", async () => {
    const vtoken = newToken();
    const mk = (id: string) =>
      db.insert(documents).values({ id, kind: "document", title: "t", ownerId: null, verificationToken: vtoken });
    await mk(newId("doc"));
    await expect(mk(newId("doc"))).rejects.toSatisfy((e: Error) =>
      /duplicate key|unique/i.test(`${e.message} ${e.cause ?? ""}`),
    );
  });
});
