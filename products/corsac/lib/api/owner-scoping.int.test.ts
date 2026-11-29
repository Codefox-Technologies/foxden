import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, inArray } from "drizzle-orm";
import { GET as auditLogGET } from "@/app/api/v1/documents/[id]/audit-log/route";
import { GET as certificateGET } from "@/app/api/v1/documents/[id]/certificate/route";
import { GET as downloadGET } from "@/app/api/v1/documents/[id]/download/route";
import { POST as fieldsPOST } from "@/app/api/v1/documents/[id]/fields/route";
import { POST as docRecipientsPOST } from "@/app/api/v1/documents/[id]/recipients/route";
import { DELETE as documentDELETE, GET as documentGET } from "@/app/api/v1/documents/[id]/route";
import { POST as sendPOST } from "@/app/api/v1/documents/[id]/send/route";
import { POST as templatizePOST } from "@/app/api/v1/documents/[id]/templatize/route";
import { POST as voidPOST } from "@/app/api/v1/documents/[id]/void/route";
import { GET as documentsGET } from "@/app/api/v1/documents/route";
import { PATCH as recipientPATCH } from "@/app/api/v1/recipients/[id]/route";
import { GET as signingUrlGET } from "@/app/api/v1/recipients/[id]/signing-url/route";
import {
  DELETE as directLinkDELETE,
  POST as directLinkPOST,
} from "@/app/api/v1/templates/[id]/direct-link/route";
import { POST as bulkSendPOST } from "@/app/api/v1/templates/[id]/bulk-send/route";
import { POST as instantiatePOST } from "@/app/api/v1/templates/[id]/documents/route";
import {
  DELETE as templateDELETE,
  GET as templateGET,
  PATCH as templatePATCH,
} from "@/app/api/v1/templates/[id]/route";
import { GET as templatesGET } from "@/app/api/v1/templates/route";
import { createApiKey, revokeApiKey, type ApiKeyRow } from "@/lib/api/keys";
import { db } from "@/lib/db/client";
import { apiKeys, documents, recipients, users } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument, getDocument, sendDocument } from "@/lib/documents/service";
import { newId } from "@/lib/ids";
import { callTool } from "@/lib/mcp/tools";

/**
 * The cross-owner perimeter for /api/v1 and the MCP toolset: an API key
 * reaches exactly what its creator owns, and another owner's document is
 * reported MISSING rather than forbidden.
 *
 * Every refusal is asserted in the same breath as the permitted call on the
 * same route, because a 404 that everybody gets proves nothing. The
 * permitted call is only ever checked for "not a 404" — the happy-path
 * status codes belong to the per-surface suites, and pinning them twice
 * would make this file break for reasons that have nothing to do with
 * ownership.
 */

const BASE = "http://localhost/api/v1";

let mine: { userId: string; key: string; row: ApiKeyRow };
let theirs: { userId: string; key: string; row: ApiKeyRow };

/** Documents owned by `theirs` — everything the intruder's key must miss. */
let theirDraftId: string;
let theirPendingId: string;
// A second pending document, untouched by the mutation cases: /void leaves
// the first one voided, and a voided document has no live signing link.
let theirLiveId: string;
let theirSignerId: string;
let theirTemplateId: string;

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function makeOwner(label: string) {
  const userId = newId("usr");
  await db.insert(users).values({
    id: userId,
    email: `scoping-${label}-${userId}@test.local`,
    name: `Scoping ${label}`,
    passwordHash: "x",
  });
  const { id, key } = await createApiKey(db, { label: `scoping-${label}`, createdBy: userId });
  const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
  return { userId, key, row };
}

beforeAll(async () => {
  mine = await makeOwner("mine");
  theirs = await makeOwner("theirs");

  // A draft with a signature field, a pending document with a live signing
  // token, and a template — between them they reach every scoped route.
  ({ id: theirDraftId } = await createDocument(db, {
    ownerId: theirs.userId,
    title: "Their Draft",
    pdf: { bytes: await pdfBytes(), filename: "draft.pdf" },
  }));
  const draftSigner = await addRecipient(db, theirDraftId, {
    name: "Their Signer",
    email: `their-draft-${theirDraftId}@test.local`,
    role: "signer",
  });
  await addField(db, theirDraftId, {
    recipientId: draftSigner.id,
    type: "signature",
    page: 1,
    x: 0.1,
    y: 0.1,
    w: 0.25,
    h: 0.05,
    required: true,
  });

  ({ id: theirPendingId } = await createDocument(db, {
    ownerId: theirs.userId,
    title: "Their Pending",
    pdf: { bytes: await pdfBytes(), filename: "pending.pdf" },
  }));
  const pendingSigner = await addRecipient(db, theirPendingId, {
    name: "Their Pending Signer",
    email: `their-pending-${theirPendingId}@test.local`,
    role: "signer",
  });
  await addField(db, theirPendingId, {
    recipientId: pendingSigner.id,
    type: "signature",
    page: 1,
    x: 0.1,
    y: 0.1,
    w: 0.25,
    h: 0.05,
    required: true,
  });
  await sendDocument(db, theirPendingId);

  ({ id: theirLiveId } = await createDocument(db, {
    ownerId: theirs.userId,
    title: "Their Live",
    pdf: { bytes: await pdfBytes(), filename: "live.pdf" },
  }));
  const liveSigner = await addRecipient(db, theirLiveId, {
    name: "Their Live Signer",
    email: `their-live-${theirLiveId}@test.local`,
    role: "signer",
  });
  theirSignerId = liveSigner.id;
  await addField(db, theirLiveId, {
    recipientId: liveSigner.id,
    type: "signature",
    page: 1,
    x: 0.1,
    y: 0.1,
    w: 0.25,
    h: 0.05,
    required: true,
  });
  await sendDocument(db, theirLiveId);

  ({ id: theirTemplateId } = await createDocument(db, {
    ownerId: theirs.userId,
    title: "Their Template",
    kind: "template",
    pdf: { bytes: await pdfBytes(), filename: "template.pdf" },
  }));
  await addRecipient(db, theirTemplateId, {
    name: "Client",
    email: `tpl-${theirTemplateId}@test.local`,
    role: "signer",
    roleName: "Client",
  });
});

// Leave `users` the way we found it: the auth suite bootstraps first-boot
// against an empty table, and file order is sequencer-dependent.
afterAll(async () => {
  for (const owner of [mine, theirs]) {
    await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, owner.userId));
    await db.delete(apiKeys).where(eq(apiKeys.createdBy, owner.userId));
    await db.delete(users).where(eq(users.id, owner.userId));
  }
});

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

const req = (who: { key: string }, path: string, method = "GET", body?: unknown) =>
  new Request(`${BASE}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${who.key}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

type Route = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

/**
 * The whole assertion, once per route: the intruder's key gets a 404 and the
 * owner's key gets anything else. Both calls hit the same handler with the
 * same argument, so the only variable is which key signs the request.
 */
async function bothWays(
  name: string,
  route: Route,
  path: (id: string) => string,
  id: string,
  method = "GET",
  body?: unknown,
) {
  const intruder = await route(req(mine, path(id), method, body), ctx(id));
  expect(intruder.status, `${name}: another owner's key must 404`).toBe(404);
  const owner = await route(req(theirs, path(id), method, body), ctx(id));
  expect(owner.status, `${name}: the owner's own key must not 404`).not.toBe(404);
}

describe("/api/v1 is scoped to the key's owner", () => {
  it("1. list routes return only the key creator's rows", async () => {
    const docs = await documentsGET(req(mine, "/documents"));
    expect(docs.status).toBe(200);
    const docBody = (await docs.json()) as { data: Array<{ id: string }> };
    expect(docBody.data.map((d) => d.id)).not.toContain(theirDraftId);
    expect(docBody.data.map((d) => d.id)).not.toContain(theirPendingId);

    // …and the owner's own key does see them, so the list is proven filtered
    // rather than simply empty.
    const theirDocs = await documentsGET(req(theirs, "/documents"));
    const theirBody = (await theirDocs.json()) as { data: Array<{ id: string }> };
    expect(theirBody.data.map((d) => d.id)).toContain(theirDraftId);

    const tpls = await templatesGET(req(mine, "/templates"));
    const tplBody = (await tpls.json()) as { data: Array<{ id: string }> };
    expect(tplBody.data.map((d) => d.id)).not.toContain(theirTemplateId);
    const theirTpls = await templatesGET(req(theirs, "/templates"));
    const theirTplBody = (await theirTpls.json()) as { data: Array<{ id: string }> };
    expect(theirTplBody.data.map((d) => d.id)).toContain(theirTemplateId);
  });

  it("2. document reads are 404 for another owner's key", async () => {
    await bothWays("GET /documents/{id}", documentGET, (i) => `/documents/${i}`, theirDraftId);
    // download + certificate answer 409 for the owner (the document is not
    // sealed) — which is the point: the ownership guard runs BEFORE the state
    // check, so the two refusals stay distinguishable.
    await bothWays(
      "GET /documents/{id}/download",
      downloadGET,
      (i) => `/documents/${i}/download`,
      theirDraftId,
    );
    await bothWays(
      "GET /documents/{id}/certificate",
      certificateGET,
      (i) => `/documents/${i}/certificate`,
      theirDraftId,
    );
    await bothWays(
      "GET /documents/{id}/audit-log",
      auditLogGET,
      (i) => `/documents/${i}/audit-log`,
      theirDraftId,
    );
  });

  it("3. document mutations are 404 for another owner's key", async () => {
    await bothWays(
      "POST /documents/{id}/recipients",
      docRecipientsPOST,
      (i) => `/documents/${i}/recipients`,
      theirDraftId,
      "POST",
      { name: "Intruder", email: "intruder@test.local", role: "signer" },
    );
    await bothWays(
      "POST /documents/{id}/fields",
      fieldsPOST,
      (i) => `/documents/${i}/fields`,
      theirDraftId,
      "POST",
      // A recipientId from another document is a 422 for the owner and must
      // still be a 404 for the intruder — the guard precedes validation.
      { recipientId: theirSignerId, type: "text", page: 1, x: 0.1, y: 0.5, w: 0.2, h: 0.04 },
    );
    await bothWays(
      "POST /documents/{id}/templatize",
      templatizePOST,
      (i) => `/documents/${i}/templatize`,
      theirDraftId,
      "POST",
      {},
    );
    await bothWays(
      "POST /documents/{id}/void",
      voidPOST,
      (i) => `/documents/${i}/void`,
      theirPendingId,
      "POST",
      {},
    );
    await bothWays(
      "POST /documents/{id}/send",
      sendPOST,
      (i) => `/documents/${i}/send`,
      theirPendingId,
      "POST",
      {},
    );
    // DELETE last: it tombstones, and a tombstoned row is a 404 for everyone.
    const stolen = await documentDELETE(
      req(mine, `/documents/${theirDraftId}`, "DELETE"),
      ctx(theirDraftId),
    );
    expect(stolen.status).toBe(404);
    const own = await documentDELETE(
      req(theirs, `/documents/${theirDraftId}`, "DELETE"),
      ctx(theirDraftId),
    );
    expect(own.status).toBe(204);
  });

  // Product owner: on screen a manager may void or delete anyone's document. A key never inherits its
  // creator's role (`requireKeyDocument`), so through the API it stays the owner's alone, shared or not.
  it("3b. a key whose creator manages Corsac, or can see the document, still cannot void or delete it", async () => {
    const make = async (title: string, send: boolean) => {
      const { id } = await createDocument(db, { ownerId: theirs.userId, title, pdf: { bytes: await pdfBytes(), filename: "x.pdf" } });
      await db.update(documents).set({ visibility: "org" }).where(eq(documents.id, id));
      if (send) {
        const signer = await addRecipient(db, id, { name: "S", email: `s-${id}@test.local`, role: "signer" });
        await addField(db, id, { recipientId: signer.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.25, h: 0.05, required: true });
        await sendDocument(db, id);
      }
      return id;
    };
    const draft = await make("Shared draft", false);
    const live = await make("Shared pending", true);
    for (const role of ["member", "admin"] as const) {
      await db.update(users).set({ role }).where(eq(users.id, mine.userId));
      expect((await voidPOST(req(mine, `/documents/${live}/void`, "POST", {}), ctx(live))).status).toBe(404);
      expect((await documentDELETE(req(mine, `/documents/${draft}`, "DELETE"), ctx(draft))).status).toBe(404);
    }
    await db.update(users).set({ role: "member" }).where(eq(users.id, mine.userId));
    const [d, l] = await Promise.all([getDocument(db, draft), getDocument(db, live)]);
    expect(d?.deletedAt).toBeNull();
    expect(l?.status).toBe("pending");
    expect((await voidPOST(req(theirs, `/documents/${live}/void`, "POST", {}), ctx(live))).status).toBe(202);
  });

  it("4. recipient routes are 404 for another owner's key — no signing token escapes", async () => {
    await bothWays(
      "GET /recipients/{id}/signing-url",
      signingUrlGET,
      (i) => `/recipients/${i}/signing-url`,
      theirSignerId,
    );
    // The permitted call really does mint a live link, so the refusal above
    // is the guard and not a broken route.
    const minted = await signingUrlGET(
      req(theirs, `/recipients/${theirSignerId}/signing-url`),
      ctx(theirSignerId),
    );
    expect(minted.status).toBe(200);
    expect((await minted.json()).url).toMatch(/\/sign\//);

    // Spelled out rather than run through bothWays: the point is that the
    // refused PATCH wrote nothing, which only holds before the owner's own
    // (permitted) call to the same route lands the same change.
    const stolen = await recipientPATCH(
      req(mine, `/recipients/${theirSignerId}`, "PATCH", { name: "Renamed By Intruder" }),
      ctx(theirSignerId),
    );
    expect(stolen.status).toBe(404);
    const [after] = await db.select().from(recipients).where(eq(recipients.id, theirSignerId));
    expect(after.name).not.toBe("Renamed By Intruder");

    const own = await recipientPATCH(
      req(theirs, `/recipients/${theirSignerId}`, "PATCH", { name: "Renamed By Owner" }),
      ctx(theirSignerId),
    );
    expect(own.status).toBe(200);
  });

  it("5. template routes are 404 for another owner's key", async () => {
    await bothWays("GET /templates/{id}", templateGET, (i) => `/templates/${i}`, theirTemplateId);
    await bothWays(
      "PATCH /templates/{id}",
      templatePATCH,
      (i) => `/templates/${i}`,
      theirTemplateId,
      "PATCH",
      { title: "Stolen Template" },
    );
    await bothWays(
      "POST /templates/{id}/documents",
      instantiatePOST,
      (i) => `/templates/${i}/documents`,
      theirTemplateId,
      "POST",
      { bindings: [{ roleName: "Client", name: "Intruder", email: "intruder@test.local" }] },
    );
    await bothWays(
      "POST /templates/{id}/direct-link",
      directLinkPOST,
      (i) => `/templates/${i}/direct-link`,
      theirTemplateId,
      "POST",
    );
    await bothWays(
      "DELETE /templates/{id}/direct-link",
      directLinkDELETE,
      (i) => `/templates/${i}/direct-link`,
      theirTemplateId,
      "DELETE",
    );
    // DELETE last, for the same reason as the document case.
    const stolen = await templateDELETE(
      req(mine, `/templates/${theirTemplateId}`, "DELETE"),
      ctx(theirTemplateId),
    );
    expect(stolen.status).toBe(404);
    const own = await templateDELETE(
      req(theirs, `/templates/${theirTemplateId}`, "DELETE"),
      ctx(theirTemplateId),
    );
    expect(own.status).toBe(204);
  });
});

describe("the MCP toolset is scoped to the key's owner", () => {
  it("6. search and list return only the key creator's rows", async () => {
    const found = await callTool(mine.row, "search_documents", {});
    expect(found.content[0].text).not.toContain(theirPendingId);
    const theirFound = await callTool(theirs.row, "search_documents", {});
    expect(theirFound.content[0].text).toContain(theirPendingId);

    const tpls = await callTool(mine.row, "list_templates", {});
    expect(tpls.content[0].text).not.toContain(theirTemplateId);
  });

  it("7. per-document tools report another owner's document as missing", async () => {
    for (const tool of ["get_document", "get_document_links", "send_document"]) {
      const res = await callTool(mine.row, tool, { document_id: theirPendingId });
      expect(res.isError, `${tool} must refuse`).toBe(true);
      expect(res.content[0].text).toContain("not found");
    }
    // The owner's own key reaches it — the refusals above are the scope.
    const own = await callTool(theirs.row, "get_document", { document_id: theirPendingId });
    expect(own.isError).toBeUndefined();
    expect(own.content[0].text).toContain(theirPendingId);
  });

  it("8. create_document_from_template cannot reach another owner's template", async () => {
    const res = await callTool(mine.row, "create_document_from_template", {
      template_id: theirTemplateId,
      roles: [{ role: "Client", name: "Intruder", email: "intruder@test.local" }],
    });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("Template not found");
  });
});

/**
 * An agent's key (0033): the organisation service identity's. It reaches what
 * any key reaches, plus the templates shared with the whole organisation,
 * which it may list, read and make documents from, and nothing more. Every
 * case above, for keys people made, is untouched by it.
 */
describe("an agent's key reaches the templates the organisation shares", () => {
  let agent: { userId: string; key: string; row: ApiKeyRow };
  let orgTpl: string;
  let adminsTpl: string;
  let privateTpl: string;
  const made: string[] = [];

  async function sharedTemplate(title: string, visibility: "org" | "admins" | "private") {
    const { id } = await createDocument(db, {
      ownerId: theirs.userId,
      title,
      kind: "template",
      pdf: { bytes: await pdfBytes(), filename: "template.pdf" },
    });
    await addRecipient(db, id, { name: "Client", email: `tpl-${id}@test.local`, role: "signer", roleName: "Client" });
    await db.update(documents).set({ visibility }).where(eq(documents.id, id));
    return id;
  }

  const ids = async (res: Response) => ((await res.json()) as { data: Array<{ id: string }> }).data.map((d) => d.id);
  const binding = { bindings: [{ roleName: "Client", name: "Ada Client", email: "ada@client.test" }] };

  beforeAll(async () => {
    const userId = newId("usr");
    await db.insert(users).values({ id: userId, email: `scoping-agent-${userId}@agents.test`, name: "Service identity", kind: "agent" });
    made.push(userId);
    const { id, key } = await createApiKey(db, { label: "scoping-agent", createdBy: userId });
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    agent = { userId, key, row: row! };
    orgTpl = await sharedTemplate("Org NDA", "org");
    adminsTpl = await sharedTemplate("Managers NDA", "admins");
    privateTpl = await sharedTemplate("Private NDA", "private");
  });

  afterAll(async () => {
    await db.update(documents).set({ ownerId: null }).where(inArray(documents.ownerId, made));
    await db.delete(apiKeys).where(inArray(apiKeys.createdBy, made));
    await db.delete(users).where(inArray(users.id, made));
  });

  it("9. lists, reads and instantiates an org-shared template it does not own, and the draft is its own", async () => {
    const listed = await ids(await templatesGET(req(agent, "/templates")));
    expect(listed).toContain(orgTpl);
    expect(listed).not.toContain(adminsTpl);
    expect(listed).not.toContain(privateTpl);

    expect((await templateGET(req(agent, `/templates/${orgTpl}`), ctx(orgTpl))).status).toBe(200);

    const created = await instantiatePOST(req(agent, `/templates/${orgTpl}/documents`, "POST", binding), ctx(orgTpl));
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const [draft] = await db.select().from(documents).where(eq(documents.id, id));
    expect(draft!.ownerId).toBe(agent.userId);
    expect(await ids(await documentsGET(req(agent, "/documents")))).toContain(id);
    expect((await documentGET(req(agent, `/documents/${id}`), ctx(id))).status).toBe(200);
  });

  it("10. the same template shared only with managers, or kept private, is a 404", async () => {
    for (const tpl of [adminsTpl, privateTpl]) {
      expect((await templateGET(req(agent, `/templates/${tpl}`), ctx(tpl))).status).toBe(404);
      expect(
        (await instantiatePOST(req(agent, `/templates/${tpl}/documents`, "POST", binding), ctx(tpl))).status,
      ).toBe(404);
    }
  });

  it("11. never edits, deletes, bulk-sends or direct-links a template it does not own", async () => {
    const at = (path = "") => `/templates/${orgTpl}${path}`;
    expect((await templatePATCH(req(agent, at(), "PATCH", { title: "Taken" }), ctx(orgTpl))).status).toBe(404);
    expect((await bulkSendPOST(req(agent, at("/bulk-send"), "POST", { rows: [binding] }), ctx(orgTpl))).status).toBe(404);
    expect((await directLinkPOST(req(agent, at("/direct-link"), "POST"), ctx(orgTpl))).status).toBe(404);
    expect((await templateDELETE(req(agent, at(), "DELETE"), ctx(orgTpl))).status).toBe(404);
    const [tpl] = await db.select().from(documents).where(eq(documents.id, orgTpl));
    expect(tpl).toMatchObject({ title: "Org NDA", deletedAt: null, ownerId: theirs.userId });
  });

  it("12. a person's key still reaches none of another owner's templates, shared or not", async () => {
    expect(await ids(await templatesGET(req(mine, "/templates")))).not.toContain(orgTpl);
    expect((await templateGET(req(mine, `/templates/${orgTpl}`), ctx(orgTpl))).status).toBe(404);
    expect(
      (await instantiatePOST(req(mine, `/templates/${orgTpl}/documents`, "POST", binding), ctx(orgTpl))).status,
    ).toBe(404);
  });

  it("13. a key whose creator is switched off is a 401, and so is a revoked agent key", async () => {
    const owner = newId("usr");
    await db.insert(users).values({ id: owner, email: `scoping-off-${owner}@test.local`, name: "Off", passwordHash: "x" });
    made.push(owner);
    const person = await createApiKey(db, { label: "scoping-off", createdBy: owner });
    expect((await documentsGET(req(person, "/documents"))).status).toBe(200);
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, owner));
    const off = await documentsGET(req(person, "/documents"));
    expect(off.status).toBe(401);
    expect(off.headers.get("www-authenticate")).toBe("Bearer");
    expect(((await off.json()) as { code: string }).code).toBe("creator_off");

    // The agent, switched off and back on: its key follows it.
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, agent.userId));
    expect((await templatesGET(req(agent, "/templates"))).status).toBe(401);
    await db.update(users).set({ deactivatedAt: null }).where(eq(users.id, agent.userId));
    expect((await templatesGET(req(agent, "/templates"))).status).toBe(200);

    const spare = await createApiKey(db, { label: "scoping-agent-spare", createdBy: agent.userId });
    expect((await templatesGET(req(spare, "/templates"))).status).toBe(200);
    await revokeApiKey(db, spare.id);
    expect((await templatesGET(req(spare, "/templates"))).status).toBe(401);
  });
});
