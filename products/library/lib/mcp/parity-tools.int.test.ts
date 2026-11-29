import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, notifications, pages, spaceMembers, spaces, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { writeDoc } from "@/lib/test/rooms";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { call, ctxOf, key, type Caller } from "./test-calls";
import { libraryToolset } from "./tools";

/**
 * The parity tools (everything a screen does, a tool does), called as the gateway calls them, each answer
 * held to its output schema (lib/mcp/test-calls.ts). What is proved, module by module: each runs the screen's own
 * function with the caller's own right (a member is refused what only a manager does, an agent what is a person's),
 * a retry with its key applies nothing twice, and no answer carries a credential (a password link, a share or an
 * invitee's link).
 */

const db = () => getDb();
let org: Org;
let admin: Caller & { name: string };
let mo: Caller & { name: string; email: string };
let ed: Caller & { name: string; email: string };
let reader: Caller & { name: string };
let agent: Caller;
let team: { id: string; slug: string; name: string };
let doc: string;

const tool = (who: Caller, name: string, args: Record<string, unknown> = {}) => call(ctxOf(who), name, { idempotency_key: key(), ...args });
const read = (who: Caller, name: string, args: Record<string, unknown> = {}) => call(ctxOf(who), name, args);

beforeAll(async () => {
  org = await seedOrg();
  admin = { ...(await seedPerson(org, { role: "admin", name: "Ada Admin" })), role: "admin", kind: "person" };
  mo = { ...(await seedPerson(org, { name: "Mo Manager" })), kind: "person" };
  ed = { ...(await seedPerson(org, { name: "Ed Editor" })), kind: "person" };
  reader = { ...(await seedPerson(org, { name: "Rae Reader" })), kind: "person" };
  const ag = await seedPerson(org, { kind: "agent", name: "Desk Agent" });
  await db().update(users).set({ ownerUserId: admin.id }).where(eq(users.id, ag.id));
  agent = { ...ag, kind: "agent", role: "member" };
  team = await seedSpace(org, { visibility: "private", name: "Proposals", members: [[mo.id, "manage"], [ed.id, "edit"], [reader.id, "read"], [ag.id, "edit"]] });
  doc = await writeDoc(org, team.id, mo as never, "Pricing", "# Pricing\n\nTwelve weeks.");
});

describe("a page's own buttons", () => {
  it("duplicates a page beside it, and a retry with the same key makes no second copy", async () => {
    const k = key();
    const first = await call(ctxOf(ed), "duplicate_page", { page_id: doc, title: "Pricing (copy)", idempotency_key: k });
    expect(first.isError).toBeFalsy();
    expect(first.data).toMatchObject({ pages_made: 1, replayed: false });
    const again = await call(ctxOf(ed), "duplicate_page", { page_id: doc, title: "Pricing (copy)", idempotency_key: k });
    expect(again.data.replayed).toBe(true);
    const copies = await db().select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, team.id), eq(pages.title, "Pricing (copy)")));
    expect(copies).toHaveLength(1);
  });

  it("gives a page a fixed name and takes it off, as Page info does", async () => {
    expect((await tool(ed, "set_page_key", { page_id: doc, key: "pricing" })).data).toMatchObject({ key: "pricing" });
    expect((await tool(ed, "set_page_key", { page_id: doc, key: "" })).data).toMatchObject({ key: null });
  });

  it("names the latest version, restores an earlier one, and favourites the page for read_home", async () => {
    expect((await tool(ed, "name_version", { page_id: doc, name: "First cut" })).data).toMatchObject({ version: 1, name: "First cut" });
    const saved = await tool(ed, "edit_page", { page_id: doc, base_version: 1, edits: [{ old: "Twelve weeks.", new: "Ten weeks." }] });
    expect(saved.isError).toBeFalsy();
    const restored = await tool(ed, "restore_version", { page_id: doc, version: 1, base_version: 2 });
    expect(restored.data).toMatchObject({ version: 3 });
    // A base that moved on is refused rather than overwritten.
    expect((await tool(ed, "restore_version", { page_id: doc, version: 1, base_version: 2 })).isError).toBe(true);
    await tool(ed, "set_favourite", { page_id: doc, on: true });
    const home = await read(ed, "read_home");
    expect(home.data.favourites.map((f: { page_id: string }) => f.page_id)).toContain(doc);
  });

  it("makes a page a template for its space, and refuses a member the organisation's", async () => {
    expect((await tool(ed, "set_template_scope", { page_id: doc, scope: "space" })).data).toMatchObject({ was: "none", scope: "space" });
    expect((await tool(ed, "set_template_scope", { page_id: doc, scope: "organisation" })).data).toMatchObject({ error: "refused" });
    expect((await tool(ed, "set_template_scope", { page_id: doc, scope: "none" })).data).toMatchObject({ scope: "none" });
  });

  it("edits and deletes only a comment of your own, deleting with confirm", async () => {
    const made = await tool(ed, "comment", { page_id: doc, body: "Check the weeks." });
    expect(made.isError).toBeFalsy();
    const page = await read(ed, "read_page", { page_id: doc, include_comments: "open" });
    const commentId = page.data.comments[0].comments[0].id as string;
    expect((await tool(ed, "edit_comment", { comment_id: commentId, body: "Check the weeks again." })).data).toMatchObject({ edited: true });
    expect((await tool(mo, "edit_comment", { comment_id: commentId, body: "Not mine." })).isError).toBe(true);
    expect((await tool(ed, "delete_comment", { comment_id: commentId, confirm: "nope" })).data).toMatchObject({ error: "invalid-argument" });
    expect((await tool(ed, "delete_comment", { comment_id: commentId, confirm: commentId })).data).toMatchObject({ deleted: true });
  });
});

describe("a space's settings and people", () => {
  it("reads what the settings tabs show, and changes only what is sent, by its managers", async () => {
    const settings = await read(reader, "read_space_settings", { space: team.slug });
    expect(settings.data.people.members.map((m: { user_id: string }) => m.user_id)).toEqual(expect.arrayContaining([mo.id, ed.id]));
    expect(settings.data.people.requests_to_edit).toEqual([]);
    expect((await tool(ed, "set_space_settings", { space: team.slug, graph_colour: 2 })).isError).toBe(true);
    const changed = await tool(mo, "set_space_settings", { space: team.slug, graph_colour: 2, rooms_may_show: true });
    expect(changed.data.changed).toEqual(["graph_colour", "rooms_may_show"]);
    expect((await read(mo, "read_space_settings", { space: team.slug })).data).toMatchObject({ access: { rooms_may_show: true }, look: { graph_colour: 2 } });
  });

  it("never switches what AI may do there: no parameter for it", async () => {
    const res = await tool(mo, "set_space_settings", { space: team.slug, ai_writes_directly: true });
    expect(res.data).toMatchObject({ error: "invalid-argument" });
  });

  it("adds a member by address, changes their right and removes them", async () => {
    const newcomer = await seedPerson(org, { name: "Nia New" });
    expect((await tool(mo, "set_space_member", { space: team.slug, email: newcomer.email, right: "read" })).isError).toBeFalsy();
    expect((await tool(mo, "set_space_member", { space: team.slug, user_id: newcomer.id, right: "edit" })).data.message).toBe("Saved.");
    expect((await tool(mo, "set_space_member", { space: team.slug, user_id: newcomer.id, right: "remove" })).data.message).toContain("Removed");
    expect(await db().select().from(spaceMembers).where(and(eq(spaceMembers.spaceId, team.id), eq(spaceMembers.userId, newcomer.id)))).toEqual([]);
  });

  it("asks to edit for a reader, which its managers then see, and refuses an agent", async () => {
    expect((await tool(reader, "request_space_access", { space: team.slug })).data).toMatchObject({ told: 1 });
    const requests = (await read(mo, "read_space_settings", { space: team.slug })).data.people.requests_to_edit;
    expect(requests.map((r: { user_id: string }) => r.user_id)).toEqual([reader.id]);
    expect((await tool(agent, "request_space_access", { space: team.slug })).data).toMatchObject({ error: "forbidden" });
    expect((await tool(mo, "answer_access_request", { space: team.slug, user_id: reader.id, answer: "decline" })).data.message).toContain("Turned down");
  });

  it("pins a space to the caller's own sidebar", async () => {
    expect((await tool(ed, "pin_space", { spaces: [team.slug], pinned: true })).data).toMatchObject({ pinned: true, done: [team.id] });
  });

  it("orders the space types for a manager, and refuses a member", async () => {
    const types = (await read(admin, "list_space_types")).data.types.map((t: { key: string }) => t.key) as string[];
    expect((await tool(ed, "order_space_types", { keys: [...types].reverse() })).data).toMatchObject({ error: "forbidden" });
    expect((await tool(admin, "order_space_types", { keys: [...types].reverse() })).data.order).toEqual([...types].reverse());
  });
});

describe("people, the brand and the inbox", () => {
  it("lists the organisation's people by level, never by a stored role word", async () => {
    const people = (await read(admin, "list_people")).data.people as Array<{ user_id: string; level: string }>;
    expect(people.find((p) => p.user_id === admin.id)!.level).toBe("manager");
    expect(JSON.stringify(people)).not.toContain('"admin"');
  });

  it("adds a person without ever answering their set-your-password link", async () => {
    const res = await tool(admin, "add_person", { email: `new@${org.domain}`, name: "New Person", level: "member" });
    expect(res.isError).toBeFalsy();
    expect(JSON.stringify(res.data)).not.toContain("/password/");
    expect((await tool(ed, "add_person", { email: `x@${org.domain}`, name: "X", level: "member" })).data).toMatchObject({ error: "forbidden" });
  });

  it("changes a person's level, and the caller's own name", async () => {
    expect((await tool(admin, "set_person", { user_id: ed.id, level: "manager" })).isError).toBeFalsy();
    expect((await db().select({ role: users.role }).from(users).where(eq(users.id, ed.id)))[0]!.role).toBe("admin");
    await tool(admin, "set_person", { user_id: ed.id, level: "member" });
    expect((await tool(reader, "set_my_name", { name: "  Rae   Reads " })).data).toMatchObject({ name: "Rae Reads" });
  });

  it("reads and sets the brand, and refuses a member", async () => {
    expect((await tool(admin, "set_brand", { accent: "#123456", paper: "Letter" })).data.brand).toMatchObject({ accent: "#123456", paper: "Letter" });
    expect((await read(ed, "describe_brand")).data.brand).toMatchObject({ accent: "#123456" });
    expect((await tool(ed, "set_brand", { paper: "A4" })).data).toMatchObject({ error: "forbidden" });
  });

  it("sets everyone's notification defaults, a topic at a time", async () => {
    const res = await tool(admin, "set_notification_defaults", { digest_hour: 7, waiting_overdue_days: 3 });
    expect(res.data.defaults).toMatchObject({ digest_hour: 7, waiting_overdue_days: 3 });
  });

  it("reads the inbox, marks it read and clears it", async () => {
    await db().insert(notifications).values({ id: newId("ntf"), organisationId: org.id, userId: ed.id, kind: "mention", title: "Mo mentioned you", href: `/p/${doc}`, inInbox: true, dedupeKey: newId("ntf") } as never);
    const inbox = await read(ed, "list_notifications");
    expect(inbox.data.unread).toBeGreaterThan(0);
    await tool(ed, "mark_notifications_read", {});
    expect((await read(ed, "list_notifications")).data.unread).toBe(0);
    await tool(ed, "clear_notifications", { all: true });
    expect((await read(ed, "list_notifications")).data.notifications).toEqual([]);
  });
});

describe("sharing a page", () => {
  it("shares a version with a colleague, who opens it once per key, and stops it with confirm", async () => {
    // A colleague outside the space: the share is what lets them read it.
    const colleague = { ...(await seedPerson(org, { name: "Cy Colleague" })), kind: "person" as const };
    const made = await tool(ed, "share_page", { page_id: doc, kind: "member", email: colleague.email, version: 1 });
    expect(made.data.error, made.data.message).toBeUndefined();
    const shareId = made.data.share_id as string;
    expect((await read(ed, "list_page_shares", { page_id: doc })).data.shares.map((s: { share_id: string }) => s.share_id)).toContain(shareId);
    expect((await read(colleague, "shared_with_me")).data.shares.map((s: { share_id: string }) => s.share_id)).toContain(shareId);
    const opened = await tool(colleague, "open_shared", { share_id: shareId });
    expect(opened.data).toMatchObject({ share_id: shareId, version: 1 });
    expect(opened.data.markdown).toContain("Twelve weeks.");
    expect((await tool(ed, "revoke_share", { page_id: doc, share_id: shareId, confirm: shareId })).data).toMatchObject({ stopped: true });
    expect((await tool(colleague, "open_shared", { share_id: shareId })).data).toMatchObject({ error: "not-found" });
  });

  it("refuses a share by link: its link is a credential no tool answers", async () => {
    expect((await tool(ed, "share_page", { page_id: doc, kind: "link", version: 1 })).data).toMatchObject({ error: "invalid-argument" });
  });
});

describe("a room's page", () => {
  let roomId: string;

  it("makes a draft room from a space, with a page in it", async () => {
    const made = await tool(mo, "create_room", { name: "Northwind: pricing", space: team.slug });
    expect(made.isError).toBeFalsy();
    roomId = made.data.room.id;
    expect(made.data.room).toMatchObject({ reachable: false });
    expect((await tool(mo, "add_room_items", { room: roomId, pages: [{ page_id: doc }] })).isError).toBeFalsy();
    const found = await read(mo, "find_pages_for_room", { room: roomId, query: "Pricing" });
    expect(found.data.pages.find((p: { page_id: string }) => p.page_id === doc)).toMatchObject({ in_room: true });
  });

  it("adds people once published, without answering anyone's link", async () => {
    expect((await tool(mo, "publish_room", { room: roomId, who_can_open: "named" })).isError).toBeFalsy();
    const added = await tool(mo, "invite_to_room", { room: roomId, people: "Ana Silva <ana@northwind.example>", how: "copy" });
    expect(added.data.added).toHaveLength(1);
    expect(JSON.stringify(added.data)).not.toMatch(/\/r\/[A-Za-z0-9_-]{20,}/);
    const people = await read(mo, "list_room_people", { room: roomId });
    expect(people.data.people.map((p: { email: string }) => p.email)).toEqual(["ana@northwind.example"]);
    const inviteeId = people.data.people[0].invitee_id as string;
    const fresh = await tool(mo, "new_invitee_link", { room: roomId, invitee_id: inviteeId });
    expect(fresh.data).toMatchObject({ mailed: false });
    expect(JSON.stringify(fresh.data)).not.toContain("/r/");
    expect((await tool(mo, "revoke_room_invitee", { room: roomId, invitee_id: inviteeId, confirm: inviteeId })).data).toMatchObject({ stopped: true });
  });

  it("sets its alerts, reads its settings, and changes its gate", async () => {
    await tool(mo, "set_room_alerts", { room: roomId, kinds: ["opened", "question"] });
    expect((await read(mo, "read_room_settings", { room: roomId })).data.settings).toMatchObject({ alerts: ["opened", "question"] });
    expect((await read(ed, "read_room_settings", { room: roomId })).data).toMatchObject({ error: "forbidden" });
    const step = await tool(mo, "set_room_gate_step", { room: roomId, kind: "owner-approval", values: { approverId: mo.id } });
    expect(step.isError).toBeFalsy();
    const stepId = step.data.step_id as string;
    expect((await read(mo, "read_room", { room: roomId })).data.gate.length).toBe(1);
    expect((await tool(mo, "remove_room_gate_step", { room: roomId, step_id: stepId, confirm: stepId })).isError).toBeFalsy();
    expect((await read(mo, "read_room", { room: roomId })).data.gate).toEqual([]);
  });

  it("refuses an editor who does not manage the room, and an agent anything that sends or invites", async () => {
    expect((await tool(ed, "set_room_alerts", { room: roomId, kinds: [] })).isError).toBe(true);
    expect((await tool(agent, "invite_to_room", { room: roomId, people: "bo@northwind.example", how: "send" })).data).toMatchObject({ error: "forbidden", who: { role: "a-person" } });
    expect((await tool(agent, "share_page", { page_id: doc, kind: "email", email: "bo@northwind.example", version: 1 })).data).toMatchObject({ error: "forbidden" });
  });
});

describe("what waits for review", () => {
  it("lets a person turn a suggestion down, never an agent, and has no tool that accepts one", async () => {
    const other = await seedSpace(org, { visibility: "private", name: "Suggest only", members: [[mo.id, "manage"], [agent.id, "edit"]] });
    await db().update(spaces).set({ aiWritesDirectly: false }).where(eq(spaces.id, other.id));
    const page = await writeDoc(org, other.id, mo as never, "Plan", "# Plan\n\nOne.");
    const proposed = await tool(agent, "propose_edit", { page_id: page, base_version: 1, markdown: "# Plan\n\nTwo." });
    expect(proposed.isError).toBeFalsy();
    const proposalId = proposed.data.proposal_id as string;
    expect((await tool(agent, "decline_proposal", { proposal_id: proposalId, all: true })).data).toMatchObject({ error: "forbidden" });
    expect((await tool(mo, "decline_proposal", { proposal_id: proposalId, all: true })).data).toMatchObject({ status: "rejected" });
    expect(libraryToolset.map((t) => t.def.name).filter((n) => /accept|review_proposal|decide_waiting/.test(n))).toEqual([]);
  });
});

describe("the screens' remaining reads", () => {
  it("lists a space's trash, AI sessions and a page's PDFs", async () => {
    const page = await writeDoc(org, team.id, mo as never, "Old notes", "x");
    await tool(mo, "move_page", { page_id: page, trash: true });
    expect((await read(mo, "list_trash", { space: team.slug })).data.pages.map((p: { page_id: string }) => p.page_id)).toContain(page);
    expect(Array.isArray((await read(mo, "list_ai_sessions")).data.sessions)).toBe(true);
    expect((await read(mo, "list_pdfs", { page_id: doc })).data.renders).toEqual([]);
  });

  it("audits the changes a tool makes as the screen's action does", async () => {
    const rows = await db().select({ action: audit.action }).from(audit).where(and(eq(audit.organisationId, org.id), eq(audit.subjectId, team.id)));
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(["space.graph_colour"]));
  });
});
