import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, inArray } from "drizzle-orm";
import { createApiKey, verifyBearer, type ApiKeyRow } from "@/lib/api/keys";
import { createInvite } from "@/lib/auth/invite";
import { db } from "@/lib/db/client";
import { adminEvents, apiKeys, documents, fields, recipients, userInvites, users, webhooks } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { createDocumentLink } from "@/lib/documents/links";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument, getDocument, sendDocument } from "@/lib/documents/service";
import { instantiate } from "@/lib/documents/templates";
import { newId } from "@/lib/ids";
import { handleMcpMessage } from "./server";
import { callTool, corsacToolset } from "./tools";

/**
 * The lifecycle tools (delete / remove / revoke / disable) against a scratch
 * database: for each, the happy path and the refusal the dashboard's guard
 * would give. The confirmation refusal for every one of them is pinned without
 * a database in tools.contract.test.ts; one case here proves it end to end
 * through the protocol core the route dispatches to (the route itself takes only
 * the codefox gateway's token).
 *
 * `set_user_active`'s last-admin rule counts admins instance-wide, so — as in
 * lib/auth/roles.int.test.ts — existing admins are demoted on the way in and
 * restored on the way out, and only this suite's own rows are removed.
 */

let owner: ApiKeyRow; // member; owns the documents
let stranger: ApiKeyRow; // member; owns nothing here
let admin: ApiKeyRow; // the only admin while this suite runs
const created: string[] = [];
let priorAdmins: string[] = [];

async function makeUser(role: "admin" | "member") {
  const id = newId("usr");
  await db.insert(users).values({ id, email: `lifecycle-${id}@test.local`, name: `Lifecycle ${role}`, role, passwordHash: "x" });
  created.push(id);
  const { key } = await createApiKey(db, { label: `lifecycle-${role}`, createdBy: id });
  const verified = await verifyBearer(db, key);
  if (!verified.ok) throw new Error("fresh key did not verify");
  return { row: verified.row, key };
}

async function makeDoc(title = "Lifecycle doc"): Promise<string> {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  const { id } = await createDocument(db, {
    ownerId: owner.createdBy,
    title,
    pdf: { bytes: Buffer.from(await pdf.save()), filename: "l.pdf" },
  });
  return id;
}

const text = (r: { content: { text: string }[] }) => r.content.map((c) => c.text).join("\n");

/** What `admin_events` says was done to a document, and by whom. */
const recorded = async (id: string) =>
  (await db.select().from(adminEvents).where(eq(adminEvents.subjectId, id))).map((e) => [e.action, e.actorUserId, e.detail]);

beforeAll(async () => {
  const admins = await db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  priorAdmins = admins.map((a) => a.id);
  if (priorAdmins.length > 0) await db.update(users).set({ role: "member" }).where(inArray(users.id, priorAdmins));
  owner = (await makeUser("member")).row;
  stranger = (await makeUser("member")).row;
  admin = (await makeUser("admin")).row;
});

afterAll(async () => {
  await db.delete(webhooks).where(inArray(webhooks.createdBy, created));
  await db.delete(userInvites).where(inArray(userInvites.invitedBy, created));
  await db.update(documents).set({ ownerId: null }).where(inArray(documents.ownerId, created));
  await db.delete(apiKeys).where(inArray(apiKeys.createdBy, created));
  await db.delete(users).where(inArray(users.id, created));
  if (priorAdmins.length > 0) await db.update(users).set({ role: "admin" }).where(inArray(users.id, priorAdmins));
});

describe("document-side tools (owner-scoped)", () => {
  it("delete_document tombstones an owned draft; refuses a stranger and a pending document", async () => {
    const id = await makeDoc();
    expect(text(await callTool(stranger, "delete_document", { document_id: id }))).toContain("Document not found");
    expect((await getDocument(db, id))!.deletedAt).toBeNull();

    const ok = await callTool(owner, "delete_document", { document_id: id });
    expect(ok.isError).toBeUndefined();
    expect((await getDocument(db, id))!.deletedAt).toBeInstanceOf(Date);
    expect(await recorded(id)).toEqual([["document.deleted", owner.createdBy, { kind: "document", title: "Lifecycle doc" }]]);

    const pending = await makeDoc();
    const signer = await addRecipient(db, pending, { name: "Sig", email: `sig-${pending}@test.local`, role: "signer" });
    await addField(db, pending, { recipientId: signer.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05, required: true });
    await sendDocument(db, pending);
    const refused = await callTool(owner, "delete_document", { document_id: pending });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("Void this document");
  });

  // Product owner: void and delete are the owner's and a manager's, as on screen.
  it("void_document and delete_document: a member who can read it is refused, a manager may", async () => {
    const draft = await makeDoc("Lifecycle shared draft");
    const live = await makeDoc("Lifecycle shared pending");
    await db.update(documents).set({ visibility: "org" }).where(inArray(documents.id, [draft, live]));
    const signer = await addRecipient(db, live, { name: "Sig", email: `sig-${live}@test.local`, role: "signer" });
    await addField(db, live, { recipientId: signer.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05, required: true });
    await sendDocument(db, live);

    for (const [tool, id] of [["delete_document", draft], ["void_document", live]] as const) {
      const refused = await callTool(stranger, tool, { document_id: id });
      expect(refused.isError).toBe(true);
      expect(text(refused)).toContain("Only the person who owns this document, or a manager, can void or delete it.");
    }
    expect((await getDocument(db, draft))!.deletedAt).toBeNull();
    expect((await getDocument(db, live))!.status).toBe("pending");

    expect((await callTool(admin, "void_document", { document_id: live })).isError).toBeUndefined();
    expect((await getDocument(db, live))!.status).toBe("voided");
    expect((await callTool(admin, "delete_document", { document_id: draft })).isError).toBeUndefined();
    expect((await getDocument(db, draft))!.deletedAt).toBeInstanceOf(Date);
  });

  it("delete_template and revoke_template_direct_link act on an owned template only", async () => {
    const id = await makeDoc("Lifecycle template");
    await db.update(documents).set({ kind: "template", directLinkSlug: `slug${id.slice(-8).toLowerCase()}` }).where(eq(documents.id, id));

    expect(text(await callTool(stranger, "revoke_template_direct_link", { template_id: id }))).toContain("Template not found");
    expect(text(await callTool(owner, "delete_template", { template_id: await makeDoc() }))).toContain("Template not found"); // a document id is not a template

    const revoked = await callTool(owner, "revoke_template_direct_link", { template_id: id });
    expect(JSON.parse(revoked.content[0]!.text)).toMatchObject({ id, directLink: null, hadLink: true });
    expect((await getDocument(db, id))!.directLinkSlug).toBeNull();

    expect(text(await callTool(stranger, "delete_template", { template_id: id }))).toContain("Template not found");
    expect((await callTool(owner, "delete_template", { template_id: id })).isError).toBeUndefined();
    expect((await getDocument(db, id))!.deletedAt).toBeInstanceOf(Date);
    expect(await recorded(id)).toEqual([["document.deleted", owner.createdBy, { kind: "template", title: "Lifecycle template" }]]);
  });

  it("delete_template says, in its answer, that an integration drew documents from the template", async () => {
    const id = await makeDoc("Integration template");
    await db.update(documents).set({ kind: "template" }).where(eq(documents.id, id));
    // An agent never signs in: what it owns came through an API key (0033).
    const agent = newId("usr");
    await db.insert(users).values({ id: agent, email: `lifecycle-${agent}@test.local`, name: "Lifecycle agent", kind: "agent" });
    created.push(agent);
    for (const ownerId of [agent, agent, owner.createdBy]) await instantiate(db, id, { ownerId, bindings: [] });

    const answer = JSON.parse((await callTool(owner, "delete_template", { template_id: id })).content[0]!.text);
    expect(answer).toMatchObject({ id, deleted: true });
    expect(answer.inUse).toMatch(/^An integration drew 2 documents from it through an API key, the last on .+, and people drew 1 more\. /);
    expect(answer.inUse).toMatch(/will fail until it is pointed at another template/);

    // A template nothing was drawn from answers as before.
    const unused = await makeDoc("Unused template");
    await db.update(documents).set({ kind: "template" }).where(eq(documents.id, unused));
    expect(JSON.parse((await callTool(owner, "delete_template", { template_id: unused })).content[0]!.text)).toEqual({ id: unused, deleted: true });
  });

  it("remove_field and remove_recipient work on an owned draft; refuse a stranger", async () => {
    const id = await makeDoc();
    const r = await addRecipient(db, id, { name: "Rm", email: `rm-${id}@test.local`, role: "signer" });
    const f = await addField(db, id, { recipientId: r.id, type: "text", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05 });

    expect(text(await callTool(stranger, "remove_field", { field_id: f.id }))).toContain("Field not found");
    expect((await callTool(owner, "remove_field", { field_id: f.id })).isError).toBeUndefined();
    expect(await db.select().from(fields).where(eq(fields.id, f.id))).toHaveLength(0);

    expect(text(await callTool(stranger, "remove_recipient", { recipient_id: r.id }))).toContain("Recipient not found");
    expect((await callTool(owner, "remove_recipient", { recipient_id: r.id })).isError).toBeUndefined();
    expect(await db.select().from(recipients).where(eq(recipients.id, r.id))).toHaveLength(0);
  });

  it("revoke_document_link clears the share link; refuses a stranger", async () => {
    const id = await makeDoc();
    await createDocumentLink(db, id);
    expect(text(await callTool(stranger, "revoke_document_link", { document_id: id }))).toContain("Document not found");
    expect((await getDocument(db, id))!.linkToken).not.toBeNull();
    const ok = await callTool(owner, "revoke_document_link", { document_id: id });
    expect(JSON.parse(ok.content[0]!.text)).toMatchObject({ id, link: null, hadLink: true });
    expect((await getDocument(db, id))!.linkToken).toBeNull();
  });

  it("confirmation is enforced by the protocol core: nothing is deleted until confirm repeats the id", async () => {
    const id = await makeDoc();
    await db.update(documents).set({ ownerId: admin.createdBy }).where(eq(documents.id, id));
    const call = async (args: Record<string, unknown>) =>
      (await handleMcpMessage(
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "delete_document", arguments: args } },
        admin,
        corsacToolset,
      )) as unknown as { result: { content: { text: string }[]; isError?: boolean } };

    const unconfirmed = await call({ document_id: id });
    expect(unconfirmed.result.isError).toBe(true);
    expect(text(unconfirmed.result)).toBe(`Confirmation required: call again with confirm set to "${id}".`);
    expect((await getDocument(db, id))!.deletedAt).toBeNull();

    const confirmed = await call({ document_id: id, confirm: id });
    expect(confirmed.result.isError).toBeUndefined();
    expect((await getDocument(db, id))!.deletedAt).toBeInstanceOf(Date);
  });
});

describe("settings-side tools (managers only)", () => {
  it("revoke_invite: refused for a member, revokes a live invite for a manager, refuses it twice", async () => {
    await createInvite(db, admin.createdBy, `invitee-${newId("usr")}@test.local`);
    const [inv] = await db.select().from(userInvites).where(eq(userInvites.invitedBy, admin.createdBy));
    expect(text(await callTool(owner, "revoke_invite", { invite_id: inv!.id }))).toContain("managers only");
    expect((await callTool(admin, "revoke_invite", { invite_id: inv!.id })).isError).toBeUndefined();
    const [after] = await db.select().from(userInvites).where(eq(userInvites.id, inv!.id));
    expect(after!.revokedAt).toBeInstanceOf(Date);
    expect(text(await callTool(admin, "revoke_invite", { invite_id: inv!.id }))).toContain("No live invitation");
  });

  it("set_user_active: refused for a member, round-trips a member, refuses the last manager", async () => {
    expect(text(await callTool(owner, "set_user_active", { user_id: stranger.createdBy, active: false }))).toContain("managers only");

    const off = await callTool(admin, "set_user_active", { user_id: stranger.createdBy, active: false });
    expect(JSON.parse(off.content[0]!.text)).toEqual({ userId: stranger.createdBy, active: false });
    const on = await callTool(admin, "set_user_active", { user_id: stranger.createdBy, active: true });
    expect(JSON.parse(on.content[0]!.text)).toEqual({ userId: stranger.createdBy, active: true });

    const last = await callTool(admin, "set_user_active", { user_id: admin.createdBy, active: false });
    expect(last.isError).toBe(true);
    expect(text(last)).toContain("only manager");
    const [still] = await db.select().from(users).where(eq(users.id, admin.createdBy));
    expect(still!.deactivatedAt).toBeNull();
  });

  it("revoke_api_key: refused for a member; a manager's revoke stamps the row and the key stops authenticating", async () => {
    const { id, key } = await createApiKey(db, { label: "lifecycle-victim", createdBy: stranger.createdBy });
    expect(text(await callTool(owner, "revoke_api_key", { key_id: id }))).toContain("managers only");
    expect((await verifyBearer(db, key)).ok).toBe(true);

    expect((await callTool(admin, "revoke_api_key", { key_id: id })).isError).toBeUndefined();
    expect(await verifyBearer(db, key)).toEqual({ ok: false, reason: "unknown" });
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, id));
    expect(row!.revokedAt).toBeInstanceOf(Date);
    expect(text(await callTool(admin, "revoke_api_key", { key_id: id }))).toContain("No live API key");
  });

  it("set_webhook_enabled and delete_webhook: refused for a member, applied for a manager", async () => {
    const id = newId("wbh");
    await db.insert(webhooks).values({ id, url: "http://203.0.113.10/hook", secret: "x", events: ["document.sent"], createdBy: admin.createdBy });

    expect(text(await callTool(owner, "set_webhook_enabled", { webhook_id: id, enabled: false }))).toContain("managers only");
    expect(text(await callTool(owner, "delete_webhook", { webhook_id: id }))).toContain("managers only");

    expect(JSON.parse((await callTool(admin, "set_webhook_enabled", { webhook_id: id, enabled: false })).content[0]!.text)).toEqual({
      webhookId: id,
      enabled: false,
    });
    const [paused] = await db.select().from(webhooks).where(eq(webhooks.id, id));
    expect(paused!.enabled).toBe(false);

    expect((await callTool(admin, "delete_webhook", { webhook_id: id })).isError).toBeUndefined();
    expect(await db.select().from(webhooks).where(eq(webhooks.id, id))).toHaveLength(0);
    expect(text(await callTool(admin, "delete_webhook", { webhook_id: id }))).toContain("Webhook not found");
  });
});

describe("settings reads (managers only, metadata only)", () => {
  const LIST_TOOLS = ["list_users", "list_invites", "list_api_keys", "list_webhooks"] as const;

  it.each(LIST_TOOLS)("%s is refused for a member, like its write tools", async (name) => {
    const res = await callTool(owner, name, {});
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("managers only");
  });

  it("each lists the ids its write tools take, and no credential material", async () => {
    const invitee = `listed-${newId("usr")}@test.local`;
    await createInvite(db, admin.createdBy, invitee);
    const [inv] = await db.select().from(userInvites).where(eq(userInvites.email, invitee));
    const hookId = newId("wbh");
    const secret = `whsec_never_${hookId}`;
    await db.insert(webhooks).values({ id: hookId, url: "http://203.0.113.11/hook", secret, events: ["document.sent"], createdBy: admin.createdBy });
    const [ownerKey] = await db.select().from(apiKeys).where(eq(apiKeys.id, owner.id));

    const payloads: Record<string, Record<string, unknown>> = {};
    for (const name of LIST_TOOLS) {
      const res = await callTool(admin, name, {});
      expect(res.isError).toBeUndefined();
      payloads[name] = JSON.parse(res.content[0]!.text);
      // No credential column under any name.
      expect(res.content[0]!.text).not.toMatch(/"(passwordHash|tokenHash|digestSha256|secret)"\s*:/);
    }
    expect(JSON.stringify(payloads)).not.toContain(ownerKey!.digestSha256);
    expect(JSON.stringify(payloads)).not.toContain(secret);

    const usersOut = payloads.list_users!.users as { id: string; active: boolean; role: string }[];
    expect(usersOut).toEqual(expect.arrayContaining([expect.objectContaining({ id: admin.createdBy, role: "admin", active: true })]));
    expect(Object.keys(usersOut[0]!).sort()).toEqual(["active", "createdAt", "deactivatedAt", "email", "id", "kind", "name", "role"]);

    const invitesOut = payloads.list_invites!.invites as { id: string }[];
    expect(invitesOut.map((i) => i.id)).toContain(inv!.id);
    expect(Object.keys(invitesOut[0]!).sort()).toEqual(["email", "expiresAt", "id", "invitedBy", "role"]);

    const keysOut = payloads.list_api_keys!.keys as { id: string }[];
    expect(keysOut.map((k) => k.id)).toEqual(expect.arrayContaining([admin.id, owner.id]));

    const hooksOut = payloads.list_webhooks!.webhooks as { id: string }[];
    expect(hooksOut.find((h) => h.id === hookId)).toEqual({
      id: hookId,
      url: "http://203.0.113.11/hook",
      events: ["document.sent"],
      enabled: true,
      createdAt: expect.stringMatching(/^\d{4}-/),
    });

    // A revoked invite drops off the list, as on the People page.
    await callTool(admin, "revoke_invite", { invite_id: inv!.id });
    const after = JSON.parse((await callTool(admin, "list_invites", {})).content[0]!.text) as { invites: { id: string }[] };
    expect(after.invites.map((i) => i.id)).not.toContain(inv!.id);
  });
});
