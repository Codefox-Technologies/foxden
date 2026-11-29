import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { and, eq, inArray } from "drizzle-orm";
import type { ApiKeyRow } from "@/lib/api/keys";
import { db } from "@/lib/db/client";
import { apiKeys, auditEvents, documents, users } from "@/lib/db/schema";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument, getDocument } from "@/lib/documents/service";
import { documentChain } from "@/lib/documents/audit-column";
import { newId } from "@/lib/ids";
import { callTool } from "./tools";

/**
 * Through the codefox gateway an agent identity reads what a member reads on Corsac's screens,
 * not only what it owns: the organisation's paper shared with
 * members, never what is kept to admins or private. It changes only its own, and what it makes is
 * recorded in the evidence under its own name. The actor is the one `/api/mcp` builds for a gateway
 * call (`createMcpAuthenticate`'s `toActor`, whose label is the user's name: suite-auth.test.ts).
 */

const MARK = newId("usr").slice(-8);
const created: string[] = [];
let owner: { id: string };
let agent: ApiKeyRow;
let member: ApiKeyRow;

async function makeUser(input: { role: "admin" | "member"; kind?: "person" | "agent"; name: string }) {
  const id = newId("usr");
  const kind = input.kind ?? "person";
  await db.insert(users).values({
    id,
    email: `agent-reads-${id}@test.local`.toLowerCase(),
    name: input.name,
    role: input.role,
    kind,
    passwordHash: kind === "agent" ? null : "x",
  });
  created.push(id);
  return { id, name: input.name };
}

/** The actor `/api/mcp` hands every tool for a gateway call made as this user. */
function gatewayActor(user: { id: string; name: string }): ApiKeyRow {
  return {
    id: "foxden_gateway",
    label: user.name,
    digestSha256: "",
    createdBy: user.id,
    scope: "full",
    expiresAt: null,
    lastUsedAt: null,
    revokedAt: null,
    createdAt: new Date(),
  };
}

async function makeDoc(title: string, visibility: "org" | "admins" | "private", kind: "document" | "template" = "document") {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  const { id } = await createDocument(db, {
    ownerId: owner.id,
    title,
    kind,
    pdf: { bytes: Buffer.from(await pdf.save()), filename: "a.pdf" },
  });
  await db.update(documents).set({ visibility }).where(eq(documents.id, id));
  return id;
}

const text = (r: { content: { text: string }[] }) => r.content.map((c) => c.text).join("\n");
const payload = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text) as Record<string, unknown>;

let shared: string;
let adminsOnly: string;
let kept: string;
let template: string;

beforeAll(async () => {
  owner = await makeUser({ role: "admin", name: `Owner ${MARK}` });
  agent = gatewayActor(await makeUser({ role: "member", kind: "agent", name: "Your agent" }));
  member = gatewayActor(await makeUser({ role: "member", name: `Member ${MARK}` }));
  shared = await makeDoc(`Mutual NDA shared ${MARK}`, "org");
  adminsOnly = await makeDoc(`Mutual NDA managers ${MARK}`, "admins");
  kept = await makeDoc(`Mutual NDA private ${MARK}`, "private");
  template = await makeDoc(`NDA template ${MARK}`, "org", "template");
  await addRecipient(db, template, { name: "Client signer", email: `signer-${MARK}@test.local`, role: "signer", roleName: "Client signer" });
});

afterAll(async () => {
  await db.update(documents).set({ ownerId: null }).where(inArray(documents.ownerId, created));
  await db.delete(apiKeys).where(inArray(apiKeys.createdBy, created));
  await db.delete(users).where(inArray(users.id, created));
});

describe("an agent identity reads what a member reads", () => {
  it("finds the paper shared with members, and not what is kept to admins or private", async () => {
    const found = payload(await callTool(agent, "search_documents", { query: MARK }));
    const ids = (found.documents as { id: string }[]).map((d) => d.id);
    expect(ids).toContain(shared);
    expect(ids).not.toContain(adminsOnly);
    expect(ids).not.toContain(kept);
    // The same answer a person who is a member gets: the agent sees no more than that.
    const theirs = payload(await callTool(member, "search_documents", { query: MARK }));
    expect((theirs.documents as { id: string }[]).map((d) => d.id).sort()).toEqual(ids.sort());
  });

  it("reads a shared document and its evidence, and reads anything else as not found", async () => {
    expect(payload(await callTool(agent, "get_document", { document_id: shared })).id).toBe(shared);
    expect(payload(await callTool(agent, "get_audit_log", { document_id: shared })).documentId).toBe(shared);
    expect(text(await callTool(agent, "get_document", { document_id: adminsOnly }))).toContain("Document not found");
    expect(text(await callTool(agent, "get_document", { document_id: kept }))).toContain("Document not found");
  });

  it("changes nothing it does not own", async () => {
    expect(text(await callTool(agent, "send_document", { document_id: shared, confirm: "send" }))).toContain("not found");
    // Deleting is its owner's or a manager's: a reader is told so in plain words.
    expect(text(await callTool(agent, "delete_document", { document_id: shared, confirm: "delete" }))).toContain(
      "Only the person who owns this document, or a manager, can void or delete it.",
    );
    expect((await getDocument(db, shared))!.status).toBe("draft");
  });

  it("lists and uses a template shared with members; the document it makes is its own, under its name", async () => {
    const listed = payload(await callTool(agent, "list_templates", {}));
    expect((listed.templates as { id: string }[]).map((t) => t.id)).toContain(template);
    expect(payload(await callTool(agent, "get_template", { template_id: template })).id).toBe(template);

    const made = payload(
      await callTool(agent, "create_document_from_template", {
        template_id: template,
        title: `Mutual NDA: Hollowmere ${MARK}`,
        roles: [{ role: "Client signer", name: "Ruth Adeyemi", email: `ruth-${MARK}@test.local` }],
      }),
    );
    const id = made.id as string;
    expect((await getDocument(db, id))!.ownerId).toBe(agent.createdBy);
    const [event] = await db
      .select({ actorName: auditEvents.actorName, authMethod: auditEvents.authMethod })
      .from(auditEvents)
      .where(and(eq(auditEvents.documentId, id), eq(auditEvents.type, "created")));
    expect(event).toEqual({ actorName: "Your agent", authMethod: "mcp_api_key" });
    // The document's Activity card names it on a machine line.
    const [first] = (await documentChain(db, id)).reverse();
    expect(first).toMatchObject({ type: "created", by: "Your agent", byTool: true });
  });
});
