import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { adminEvents, documents, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { createDocument } from "./service";
import { TransferRefused, transferDocumentsToAgent } from "./transfer";

/**
 * `scripts/transfer-documents.ts`'s rules (0033): drafts made with a person's
 * key are handed to the agent before the integration swaps to the agent's
 * key. A dry run changes nothing; a real one moves documents only, never
 * templates, and records each move.
 */

const made: string[] = [];
let admin: { id: string; email: string };
let person: string;
let agent: { id: string; email: string };
let draft: string;
let template: string;

async function pdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function user(kind: "person" | "agent", role: "admin" | "member") {
  const id = newId("usr");
  const email = `transfer-${kind}-${id}@test.local`;
  await db.insert(users).values({ id, email, name: kind, kind, role });
  made.push(id);
  return { id, email };
}

beforeAll(async () => {
  admin = await user("person", "admin");
  person = (await user("person", "member")).id;
  agent = await user("agent", "member");
  ({ id: draft } = await createDocument(db, { ownerId: person, title: "NDA draft", pdf: { bytes: await pdf(), filename: "a.pdf" } }));
  ({ id: template } = await createDocument(db, {
    ownerId: person,
    title: "NDA template",
    kind: "template",
    pdf: { bytes: await pdf(), filename: "t.pdf" },
  }));
});

afterAll(async () => {
  await db.delete(adminEvents).where(inArray(adminEvents.subjectId, [draft, template]));
  await db.update(documents).set({ ownerId: null }).where(inArray(documents.ownerId, made));
  await db.delete(users).where(inArray(users.id, made));
});

const ownerOf = async (id: string) => (await db.select().from(documents).where(eq(documents.id, id)))[0]!.ownerId;

describe("transferDocumentsToAgent", () => {
  it("is a dry run unless told to apply, and changes nothing", async () => {
    const plan = await transferDocumentsToAgent(db, { to: agent.email, by: admin.email, documentIds: [draft, template, "doc_missing"], apply: false });
    expect(plan.lines.map((l) => [l.id, l.outcome])).toEqual([
      [draft, "would_move"],
      [template, "not_a_document"],
      ["doc_missing", "not_found"],
    ]);
    expect(await ownerOf(draft)).toBe(person);
    expect(await db.select().from(adminEvents).where(eq(adminEvents.subjectId, draft))).toHaveLength(0);
  });

  it("hands a document to the agent, records it, and never moves a template", async () => {
    const done = await transferDocumentsToAgent(db, { to: agent.id, by: admin.email.toUpperCase(), documentIds: [draft, template], apply: true });
    expect(done.lines.map((l) => l.outcome)).toEqual(["moved", "not_a_document"]);
    expect(await ownerOf(draft)).toBe(agent.id);
    expect(await ownerOf(template)).toBe(person);
    const [event] = await db.select().from(adminEvents).where(eq(adminEvents.subjectId, draft));
    expect(event).toMatchObject({
      actorUserId: admin.id,
      action: "document.transferred_to_agent",
      detail: { fromUserId: person, toUserId: agent.id },
    });

    const again = await transferDocumentsToAgent(db, { to: agent.id, by: admin.id, documentIds: [draft], apply: true });
    expect(again.lines[0]!.outcome).toBe("already_theirs");
  });

  it("refuses a target that is not an agent, and an actor who is not a manager", async () => {
    await expect(transferDocumentsToAgent(db, { to: person, by: admin.id, documentIds: [template], apply: true })).rejects.toBeInstanceOf(TransferRefused);
    await expect(transferDocumentsToAgent(db, { to: agent.id, by: person, documentIds: [draft], apply: true })).rejects.toThrow(
      "is not an active manager",
    );
  });
});
