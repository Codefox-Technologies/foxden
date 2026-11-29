/**
 * Who does what with templates (design §7.2, docs/templates.md): a space's editors mark a template for
 * it and an admin one for the organisation; its managers decide whether the organisation's are offered
 * there; a template in a space the person cannot read is never offered; and a copy goes only where its
 * person may edit.
 */
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, pages } from "@/lib/db/schema";
import { trashPage } from "@/lib/pages/write";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { setMemberRight } from "@/lib/spaces/write";
import { copyTemplate } from "./copy";
import { templatesFor } from "./list";
import { MIRRORED_TEMPLATE, ORGANISATION_IS_ADMINS, setTemplateScope, templateScopeOf } from "./mark";
import { offersOrganisationTemplates, setOfferOrganisationTemplates } from "./settings";
import { doc } from "./test-fixtures";

const db = () => getDb();
const trail = (subjectId: string, action: string) => db().select({ actorId: audit.actorId, detail: audit.detail }).from(audit).where(and(eq(audit.subjectId, subjectId), eq(audit.action, action))).orderBy(audit.createdAt);
const ids = (list: Array<{ id: string }>) => list.map((t) => t.id);

async function world() {
  const org = await seedOrg();
  const admin = await seedPerson(org, { role: "admin", name: "Ann Admin" });
  const manager = await seedPerson(org, { name: "Max Manager" });
  const editor = await seedPerson(org, { name: "Eve Editor" });
  const reader = await seedPerson(org, { name: "Ray Reader" });
  const team = await seedSpace(org, { name: "Team", visibility: "org", members: [[manager.id, "manage"], [editor.id, "edit"], [admin.id, "edit"], [reader.id, "read"]] });
  const client = await seedSpace(org, { name: "Client", visibility: "private", members: [[manager.id, "manage"], [editor.id, "edit"], [reader.id, "read"]] });
  return { org, admin, manager, editor, reader, team, client };
}

describe("marking a template", () => {
  it("a space's editors make one for it; only a manager makes one for the organisation or changes one; each change is audited", async () => {
    const { admin, editor, reader, team } = await world();
    const page = await doc(editor, team.id, "Brief", "# Brief\n");

    await expect(setTemplateScope(db(), reader, page, "space")).rejects.toThrow(/read this space but not edit it/);
    expect(await setTemplateScope(db(), editor, page, "space")).toEqual({ from: null, to: "space" });
    expect(await templateScopeOf(db(), reader, page)).toBe("space");
    await expect(setTemplateScope(db(), editor, page, "organisation")).rejects.toThrow(ORGANISATION_IS_ADMINS);
    expect(await setTemplateScope(db(), admin, page, "organisation")).toEqual({ from: "space", to: "organisation" });
    // An editor can neither narrow nor clear the organisation's; unchanged writes nothing.
    await expect(setTemplateScope(db(), editor, page, "space")).rejects.toThrow(ORGANISATION_IS_ADMINS);
    await expect(setTemplateScope(db(), editor, page, null)).rejects.toThrow(ORGANISATION_IS_ADMINS);
    expect(await setTemplateScope(db(), admin, page, "organisation")).toEqual({ from: "organisation", to: "organisation" });
    expect(await setTemplateScope(db(), admin, page, null)).toEqual({ from: "organisation", to: null });
    expect(await templateScopeOf(db(), editor, page)).toBeNull();

    expect(await trail(page, "page.template")).toEqual([
      { actorId: editor.id, detail: { from: null, to: "space" } },
      { actorId: admin.id, detail: { from: "space", to: "organisation" } },
      { actorId: admin.id, detail: { from: "organisation", to: null } },
    ]);
  });

  it("never marks a mirrored page, a page in the trash, or one the person cannot read", async () => {
    const { org, admin, editor, team } = await world();
    const mirror = await seedSpace(org, { kind: "mirrored", visibility: "org", members: [[admin.id, "manage"]] });
    const mirrored = await doc(admin, team.id, "Runbook", "# Runbook\n");
    // A mirror's pages are written by its runs only; one is put there by hand.
    await db().update(pages).set({ spaceId: mirror.id }).where(eq(pages.id, mirrored));
    await expect(setTemplateScope(db(), admin, mirrored, "space")).rejects.toThrow(MIRRORED_TEMPLATE);

    const gone = await doc(editor, team.id, "Old", "Old.\n");
    await trashPage(db(), editor, gone);
    await expect(setTemplateScope(db(), editor, gone, "space")).rejects.toThrow(/Restore the page/);

    const outsider = await seedPerson(await seedOrg());
    const page = await doc(editor, team.id, "Brief", "# Brief\n");
    await expect(setTemplateScope(db(), outsider, page, "space")).rejects.toThrow(/does not exist, or you cannot open it/);
    await expect(setTemplateScope(db(), outsider, "pge_doesnotexist00", "space")).rejects.toThrow(/does not exist, or you cannot open it/);
  });
});

describe("the space's switch for the organisation's templates", () => {
  it("is on until its managers switch it off, is theirs alone, and is audited", async () => {
    const { org, manager, editor, team } = await world();
    expect(await offersOrganisationTemplates(db(), team.id)).toBe(true);
    await expect(setOfferOrganisationTemplates(db(), editor, team.id, false)).rejects.toThrow(/managing this space/);
    expect(await setOfferOrganisationTemplates(db(), manager, team.id, false)).toBe(true);
    expect(await setOfferOrganisationTemplates(db(), manager, team.id, false)).toBe(false);
    expect(await offersOrganisationTemplates(db(), team.id)).toBe(false);
    expect(await trail(team.id, "space.organisation_templates")).toEqual([{ actorId: manager.id, detail: { from: true, to: false } }]);

    // An agent switches it only while a person manages the space beside it.
    const agent = await seedPerson(org, { kind: "agent" });
    const own = await seedSpace(org, { name: "Agent's", visibility: "private", members: [[agent.id, "manage"]] });
    await expect(setOfferOrganisationTemplates(db(), agent, own.id, false)).rejects.toThrow(/needs a person managing it/);
    await setMemberRight(db(), agent, own.id, manager.id, "manage");
    expect(await setOfferOrganisationTemplates(db(), agent, own.id, false)).toBe(true);
  });

  it("decides whether the organisation's templates from other spaces are offered and copied there; another space's own never are", async () => {
    const { admin, manager, editor, team, client } = await world();
    const brief = await doc(editor, team.id, "Brief", "# Brief\n");
    const checklist = await doc(editor, team.id, "Checklist", "- [ ] one\n");
    await setTemplateScope(db(), admin, brief, "organisation");
    await setTemplateScope(db(), editor, checklist, "space");
    const local = await doc(editor, client.id, "Kick-off", "# Kick-off\n");
    await setTemplateScope(db(), editor, local, "space");

    expect(await templatesFor(db(), editor, team.id)).toMatchObject({ own: [{ id: brief, scope: "organisation" }, { id: checklist, scope: "space" }], organisation: [] });
    expect(await templatesFor(db(), editor, client.id)).toMatchObject({ own: [{ id: local, title: "Kick-off" }], organisation: [{ id: brief, spaceName: "Team" }] });
    expect(await copyTemplate(editor, { templateId: brief, spaceId: client.id })).toMatchObject({ ok: true });
    expect(await copyTemplate(editor, { templateId: checklist, spaceId: client.id })).toMatchObject({ ok: false, reason: "not-offered" });

    await setOfferOrganisationTemplates(db(), manager, client.id, false);
    expect(await templatesFor(db(), editor, client.id)).toMatchObject({ own: [{ id: local }], organisation: [] });
    expect(await copyTemplate(editor, { templateId: brief, spaceId: client.id })).toMatchObject({ ok: false, reason: "not-offered" });
    // Its own are still offered, and the organisation's still are in the space they live in.
    expect(await copyTemplate(editor, { templateId: local, spaceId: client.id })).toMatchObject({ ok: true });
    expect(await copyTemplate(editor, { templateId: brief, spaceId: team.id })).toMatchObject({ ok: true });
  });
});

describe("what a person is offered and where a copy goes", () => {
  it("never offers a template in a space the person cannot read, and answers it as a missing one", async () => {
    const { org, admin, editor, team } = await world();
    const board = await seedSpace(org, { name: "Board", visibility: "private", members: [[admin.id, "manage"]] });
    const secret = await doc(admin, board.id, "Board pack", "# Board pack\n");
    await setTemplateScope(db(), admin, secret, "organisation");
    const open = await doc(editor, team.id, "Brief", "# Brief\n");
    await setTemplateScope(db(), admin, open, "organisation");

    const offered = await templatesFor(db(), editor, team.id);
    expect(ids([...offered!.own, ...offered!.organisation])).toEqual([open]);
    expect(await templatesFor(db(), admin, team.id)).toMatchObject({ organisation: [{ id: secret }] });
    const missing = await copyTemplate(editor, { templateId: "pge_doesnotexist00", spaceId: team.id });
    expect(await copyTemplate(editor, { templateId: secret, spaceId: team.id })).toEqual(missing);
    expect(missing).toEqual({ ok: false, reason: "not-found", message: "That template does not exist, or you cannot open it." });

    // A template in the trash is not offered either, nor is a page that is not one.
    await trashPage(db(), editor, open);
    expect(ids((await templatesFor(db(), editor, team.id))!.own)).toEqual([]);
    expect(await copyTemplate(editor, { templateId: open, spaceId: team.id })).toEqual(missing);
    const plain = await doc(editor, team.id, "Plain", "Plain.\n");
    expect(await copyTemplate(editor, { templateId: plain, spaceId: team.id })).toEqual(missing);
  });

  it("refuses a place the person cannot edit: read only, unreadable, or a parent elsewhere", async () => {
    const { org, editor, reader, team, client } = await world();
    const brief = await doc(editor, team.id, "Brief", "# Brief\n");
    await setTemplateScope(db(), editor, brief, "space");
    expect(await copyTemplate(reader, { templateId: brief, spaceId: team.id })).toEqual({ ok: false, reason: "forbidden", message: "You can read this space but not edit it." });
    const outsider = await seedPerson(org);
    expect(await copyTemplate(outsider, { templateId: brief, spaceId: client.id })).toMatchObject({ ok: false, reason: "not-found" });
    const elsewhere = await doc(editor, client.id, "Elsewhere", "x\n");
    expect(await copyTemplate(editor, { templateId: brief, spaceId: team.id, parentId: elsewhere })).toMatchObject({ ok: false, reason: "not-found" });
    // Into a page of the space, it lands there.
    const folder = await doc(editor, team.id, "Briefs", "", { folder: true });
    const copied = await copyTemplate(editor, { templateId: brief, spaceId: team.id, parentId: folder, title: "Brief for Acme" });
    expect(copied).toMatchObject({ ok: true, pages: 1 });
  });
});
