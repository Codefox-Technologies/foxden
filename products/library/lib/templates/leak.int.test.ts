/**
 * The permission rule (§7.5) for templates (docs/templates.md): a person never learns the title or the
 * existence of a template in a space they cannot read, whatever it is marked for, and copying one shows
 * nothing more of what they cannot read. Three people try, as the shell's leak test has them: a member
 * of the same organisation with no row in the space, that organisation's admin (a private space is its
 * members' alone, admins included), and an admin of another organisation.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { readablePageImage } from "@/lib/files/read";
import { volumeStore } from "@/lib/files/store";
import { uploadDocImage } from "@/lib/files/upload";
import { readablePages, spacePages } from "@/lib/pages/queries";
import type { Viewer } from "@/lib/spaces/access";
import { chunks, PNG } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { write } from "@/lib/write/test-fixtures";
import { copyTemplate } from "./copy";
import { organisationTemplates, spaceTemplates, templatesFor } from "./list";
import { setTemplateScope, templateScopeOf } from "./mark";
import { setOfferOrganisationTemplates } from "./settings";
import { copiedTree, doc } from "./test-fixtures";

const db = () => getDb();
const SECRET = "Acquisition of Apex Rigging";
const root = mkdtempSync(path.join(os.tmpdir(), "library-templates-leak-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

let owner: Viewer;
let outsiders: Array<[string, Viewer]>;
let secret: { id: string };
let open: { id: string };
let forOrg: string;
let forSpace: string;
let handbook: string;
let shot = "";

beforeAll(async () => {
  const org = await seedOrg();
  owner = await seedPerson(org, { role: "admin" });
  const member = await seedPerson(org);
  const admin = await seedPerson(org, { role: "admin" });
  const foreignAdmin = await seedPerson(await seedOrg(), { role: "admin" });
  outsiders = [["a member without a row", member], ["the organisation's admin", admin], ["another organisation's admin", foreignAdmin]];

  secret = await seedSpace(org, { name: `${SECRET} space`, visibility: "private", members: [[owner.id, "manage"]] });
  open = await seedSpace(org, { name: "Handbook", visibility: "org", members: [[owner.id, "manage"], [member.id, "edit"], [admin.id, "edit"]] });
  forOrg = await doc(owner, secret.id, `${SECRET}, data room`, "# Data room\n");
  await doc(owner, secret.id, `${SECRET}, terms`, "Terms.\n", { parentId: forOrg });
  forSpace = await doc(owner, secret.id, `${SECRET}, checklist`, "- [ ] one\n");
  await setTemplateScope(db(), owner, forOrg, "organisation");
  await setTemplateScope(db(), owner, forSpace, "space");

  // An open template whose text shows an image held by a page in the secret space, and links to it.
  const image = Buffer.concat([PNG, randomBytes(32)]);
  shot = createHash("sha256").update(image).digest("hex");
  const up = await uploadDocImage({ actor: { id: owner.id, kind: "person" }, organisationId: org.id, pageId: forSpace, body: chunks(image) }, { store });
  if (!up.ok) throw new Error(up.message);
  handbook = await doc(owner, open.id, "Starter", "");
  await write({ organisationId: org.id, pageId: handbook, userId: owner.id }, `# Starter\n\n![chart](${up.url})\n\nSee [the checklist](/p/${forSpace}).\n`);
  await setTemplateScope(db(), owner, handbook, "organisation");
});

const leaks = (value: unknown) => JSON.stringify(value).includes(SECRET);

describe.each([0, 1, 2])("no template in a space they cannot read reaches %#", (i) => {
  const who = () => outsiders[i]![1];

  it("in what they are offered, the organisation's set, a space's set or a page's mark", async () => {
    const offered = await templatesFor(db(), who(), open.id);
    expect(leaks(offered)).toBe(false);
    expect(leaks(await organisationTemplates(db(), who()))).toBe(false);
    expect(await spaceTemplates(db(), who(), secret.id)).toEqual([]);
    expect(await templatesFor(db(), who(), secret.id)).toBeNull();
    for (const id of [forOrg, forSpace]) expect(await templateScopeOf(db(), who(), id)).toBeNull();
    expect(leaks(await readablePages(db(), who()))).toBe(false);
    expect(await spacePages(db(), who(), secret.id)).toEqual([]);
  });

  it("in a copy, a mark or the switch, each answered as for one that does not exist", async () => {
    for (const id of [forOrg, forSpace]) {
      expect(await copyTemplate(who(), { templateId: id, spaceId: open.id }, { store })).toEqual(await copyTemplate(who(), { templateId: "pge_doesnotexist00", spaceId: open.id }, { store }));
      await expect(setTemplateScope(db(), who(), id, null)).rejects.toThrow(/does not exist, or you cannot open it/);
    }
    await expect(setOfferOrganisationTemplates(db(), who(), secret.id, false)).rejects.toThrow(/does not exist, or you cannot open it/);
    expect(await templateScopeOf(db(), owner, forOrg)).toBe("organisation");
  });
});

describe("a copy of a template they can read", () => {
  it("shows them nothing more of a page they cannot read: its image stays that page's, its link stays as written", async () => {
    const member = outsiders[0]![1];
    const copied = await copyTemplate(member, { templateId: handbook, spaceId: open.id, title: "My starter" }, { store });
    if (!copied.ok) throw new Error(copied.message);
    const [copy] = await copiedTree(copied.pageId);
    expect(copy!.versions[0]!.markdown).toBe(`# Starter\n\n![chart](/api/pages/${forSpace}/images/${shot})\n\nSee [the checklist](/p/${forSpace}).\n`);
    expect(await readablePageImage(db(), member, copy!.id, shot)).toBeNull();
    expect(await readablePageImage(db(), member, forSpace, shot)).toBeNull();
    expect(await readablePageImage(db(), owner, forSpace, shot)).not.toBeNull();
  });
});
