/**
 * The client-material importer (§8.6, Appendix A.1) on a small plan of the real plan's shape: one
 * client space per Fennec company, chains as versions, pairs, the plan's facts on each page, every
 * hash checked, skips and refusals reported, confidential material kept to admins, and a second run
 * that changes nothing.
 */
import { createHash } from "node:crypto";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, pages, spaces, versions } from "@/lib/db/schema";
import { makePdf } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { importClientPlan, readPlan, type ClientPlanReport } from "./client-plan";
import { freshStore, removeTemp, tempDir } from "./test-fixtures";
import { typeIdOf } from "@/lib/test/space-types";
import { defineSpaceType, spaceTypeBy } from "@/lib/spaces/types";

const db = () => getDb();
const store = freshStore();
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

describe("the client-material importer", () => {
  const dir = tempDir();
  const files: Record<string, Buffer> = {};
  const put = (rel: string, data: string | Buffer) => {
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), bytes);
    files[rel] = bytes;
    return { sizeBytes: bytes.length, sha256: sha(bytes) };
  };
  let planFile: string;
  let org: Awaited<ReturnType<typeof seedOrg>>;
  let admin: Awaited<ReturnType<typeof seedPerson>>;
  let member: Awaited<ReturnType<typeof seedPerson>>;
  let real: ClientPlanReport;
  const imp = { action: "import", rule: "import", reason: "client material", audience: "internal", confidential: false };

  beforeAll(async () => {
    org = await seedOrg();
    admin = await seedPerson(org, { role: "admin" });
    member = await seedPerson(org);
    // Beta's space is private, without the admin in it; Gamma's is open to every member.
    const beta = await seedSpace(org, { kind: "client", visibility: "private", members: [[member.id, "manage"]], name: "Beta" });
    await db().update(spaces).set({ linkedRecordId: "cmp_beta" }).where(eq(spaces.id, beta.id));
    const gamma = await seedSpace(org, { kind: "client", visibility: "org", members: [[admin.id, "manage"]], name: "Gamma" });
    await db().update(spaces).set({ linkedRecordId: "cmp_gamma" }).where(eq(spaces.id, gamma.id));

    const changed = put("clients/acme/changed.md", "# Changed\n\nAs planned.\n");
    put("clients/acme/changed.md", "# Changed\n\nEdited after the plan was made.\n");
    const plan = {
      format: "fennec-client-import-plan",
      version: 1,
      createdAt: "2026-10-22T05:45:55.671Z",
      roots: [path.join(dir, "clients"), path.join(dir, "legal")],
      groups: [
        {
          root: path.join(dir, "clients"),
          folder: "acme",
          companyId: "cmp_acme",
          companyName: "Acme",
          dealId: "dl_acme",
          files: [
            { ...imp, path: "notes.md", ...put("clients/acme/notes.md", "# Acme notes\n\nThey want it by March.\n"), title: "Acme notes", kind: "internal_note" },
            { ...imp, path: "deck-open.pdf", ...put("clients/acme/deck-open.pdf", makePdf(["Acme deck, open cut"])), title: "Acme deck", kind: "deck", audience: "client", cut: "open", versionOf: null, versionRank: 1 },
            { ...imp, path: "deck-locked.pdf", ...put("clients/acme/deck-locked.pdf", makePdf(["Acme deck, locked cut"])), title: "Acme deck", kind: "deck", audience: "client", cut: "locked", versionOf: null, versionRank: null },
            { ...imp, path: "audit.md", ...put("clients/acme/audit.md", "# Audit\n\nFindings in their system.\n"), title: "Audit", kind: "report", confidential: true, confidentialReason: "security findings", modifiedAt: "2026-07-01T09:00:00.000Z" },
            { ...imp, path: "changed.md", ...changed, title: "Changed" },
            { ...imp, path: "missing.pdf", sizeBytes: 10, sha256: sha("never written"), title: "Missing" },
            { ...imp, path: "review.pdf", ...put("clients/acme/review.pdf", makePdf(["Which cut?"])), title: "Review", review: "versions or cuts?" },
            { path: "src/", action: "refuse", rule: "source-tree", reason: "a code repository", fileCount: 12, credentialFiles: [".env"] },
            { path: "shot.png", action: "skip", rule: "image-set", reason: "screenshots", sizeBytes: 3, sha256: sha("png") },
          ],
          decisions: [],
          proposals: [],
        },
        {
          root: path.join(dir, "legal"),
          folder: "",
          companyId: "cmp_acme",
          companyName: "Acme",
          dealId: "dl_acme",
          files: [{ ...imp, path: "nda.md", ...put("legal/nda.md", "# Mutual NDA\n\nBetween Acme and us.\n"), title: "Mutual NDA", kind: "agreement", pairedWith: "pdf/nda.pdf" }],
        },
        {
          root: path.join(dir, "legal"),
          folder: "pdf",
          companyId: "cmp_acme",
          companyName: "Acme",
          dealId: "dl_acme",
          files: [
            { ...imp, path: "nda.pdf", ...put("legal/pdf/nda.pdf", makePdf(["Mutual NDA, sent"])), title: "Mutual NDA", kind: "agreement", pairedWith: "nda.md", versionOf: null, versionRank: 1 },
            { ...imp, path: "nda signed.pdf", ...put("legal/pdf/nda signed.pdf", makePdf(["Mutual NDA, signed"])), title: "Mutual NDA", kind: "agreement", versionOf: "nda.pdf", versionRank: 2 },
          ],
        },
        { root: path.join(dir, "clients"), folder: "beta", companyId: "cmp_beta", companyName: "Beta", dealId: null, files: [{ ...imp, path: "b.md", ...put("clients/beta/b.md", "Beta.\n"), title: "B" }] },
        { root: path.join(dir, "clients"), folder: "gamma", companyId: "cmp_gamma", companyName: "Gamma", dealId: null, files: [{ ...imp, path: "conf.md", ...put("clients/gamma/conf.md", "Secret.\n"), title: "Conf", confidential: true }] },
        { root: path.join(dir, "clients"), folder: "", companyId: null, companyName: null, dealId: null, files: [{ ...imp, path: "house.md", ...put("clients/house.md", "Ours.\n") }] },
        { root: path.join(dir, "clients"), folder: "gone", companyId: "cmp_gone", companyName: "Gone", dealId: null, files: [{ path: "x.md", action: "skip", rule: "stays-in-git", reason: "house source" }] },
      ],
      readied: {},
    };
    planFile = path.join(dir, "plan.json");
    writeFileSync(planFile, JSON.stringify(plan));
    // When each file last changed, as its disk says (the plan gives the audit's own time instead).
    const touch = (rel: string, at: string) => utimesSync(path.join(dir, rel), new Date(at), new Date(at));
    touch("clients/acme/notes.md", "2026-08-15T08:30:00.000Z");
    touch("legal/pdf/nda.pdf", "2026-09-01T12:00:00.000Z");
    touch("legal/pdf/nda signed.pdf", "2026-09-20T16:45:00.000Z");
    touch("clients/acme/audit.md", "2026-10-30T10:00:00.000Z");
  });

  afterAll(removeTemp);

  const acmePages = async () => {
    const [acme] = await db().select().from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.linkedRecordId, "cmp_acme")));
    return { acme, all: acme ? await db().select().from(pages).where(eq(pages.spaceId, acme.id)) : [] };
  };

  it("dry run: reports everything and writes nothing", async () => {
    const dry = await importClientPlan({ importer: admin, plan: await readPlan(planFile), dryRun: true }, { store });
    if (!dry.ok) throw new Error(dry.message);
    expect(dry.clients.map((c) => [c.name, c.space.outcome, c.space.visibility, c.pages, c.versions])).toEqual([
      ["Acme", "create", "admins", 6, 7],
      ["Beta", "refused", null, 0, 0],
      ["Gamma", "existing", "org", 0, 0],
    ]);
    expect(dry.pairs).toBe(1);
    expect((await acmePages()).acme).toBeUndefined();
  });

  it("imports each client's material into its client space, checked against the plan", async () => {
    const r = await importClientPlan({ importer: admin, plan: await readPlan(planFile), dryRun: false }, { store });
    if (!r.ok) throw new Error(r.message);
    real = r;
    const { acme, all } = await acmePages();
    // Confidential material in it: the space is for admins, since phase 1 has no narrower page rule.
    expect(acme).toMatchObject({ kind: "shared", typeId: await typeIdOf(admin.organisationId, "client"), name: "Acme", visibility: "admins", createdBy: admin.id, createdChannel: "import" });
    const page = (title: string, cut?: string) => all.find((p) => p.title === title && (!cut || p.clientMeta?.cut === cut))!;
    expect(all.map((p) => [p.title, p.kind]).sort()).toEqual(
      [["Acme deck", "file"], ["Acme deck", "file"], ["Acme notes", "doc"], ["Audit", "doc"], ["Mutual NDA", "doc"], ["Mutual NDA", "file"], ["Acme", "doc"], ["Clients", "doc"], ["Legal", "doc"], ["PDF", "doc"]].sort(),
    );
    expect(page("Acme notes").clientMeta).toEqual({ fennecDealId: "dl_acme", kind: "internal_note", audience: "internal", confidential: false });
    expect(page("Acme deck", "open").clientMeta).toMatchObject({ audience: "client", cut: "open", kind: "deck" });
    expect(page("Acme deck", "locked").clientMeta).toMatchObject({ cut: "locked" });
    expect(page("Audit").clientMeta).toMatchObject({ confidential: true, kind: "report" });
    // What the plan says is the page's classification too (0059): rooms read that.
    expect([page("Acme notes"), page("Acme deck", "open"), page("Audit")].map((p) => [p.audience, p.confidential])).toEqual([["internal", false], ["client", false], ["internal", true]]);
    // Folders read as words (titles.ts); "Acme" the folder is the doc page holding the notes.
    const folder = (title: string) => all.find((p) => p.title === title && p.kind === "doc" && all.some((c) => c.parentId === p.id))!;
    expect(page("Acme notes").parentId).toBe(folder("Acme").id);
    expect(folder("Acme").parentId).toBe(folder("Clients").id);
    // Made as folders (0017); nothing else the import made is one.
    expect(all.filter((p) => p.madeAsFolder).every((p) => p.kind === "doc" && all.some((c) => c.parentId === p.id))).toBe(true);
    expect([folder("Acme"), folder("Clients")].map((p) => p.madeAsFolder)).toEqual([true, true]);

    // The chain is one page, its versions in rank order; the doc is the file as it was, without the H1 that repeats its title.
    const ndaPdf = all.find((p) => p.title === "Mutual NDA" && p.kind === "file")!;
    const ndaDoc = all.find((p) => p.title === "Mutual NDA" && p.kind === "doc")!;
    const chain = await db().select().from(versions).where(eq(versions.pageId, ndaPdf.id)).orderBy(versions.number);
    expect(chain.map((v) => [v.number, v.blobHash, v.fileName, v.channel, v.authorIds, v.importedBy])).toEqual([
      [1, sha(files["legal/pdf/nda.pdf"]!), "nda.pdf", "import", [admin.id], admin.id],
      [2, sha(files["legal/pdf/nda signed.pdf"]!), "nda signed.pdf", "import", [admin.id], admin.id],
    ]);
    const [notes] = await db().select().from(versions).where(eq(versions.pageId, page("Acme notes").id));
    expect(files["clients/acme/notes.md"]!.toString()).toBe("# Acme notes\n\nThey want it by March.\n");
    expect(notes!.markdown).toBe("They want it by March.\n");
    // Each version is as old as its file, never the moment of the import; a page as its first file.
    expect(chain.map((v) => v.createdAt.toISOString())).toEqual(["2026-09-01T12:00:00.000Z", "2026-09-20T16:45:00.000Z"]);
    expect(ndaPdf.createdAt.toISOString()).toBe("2026-09-01T12:00:00.000Z");
    expect(notes!.createdAt.toISOString()).toBe("2026-08-15T08:30:00.000Z");
    const [audited] = await db().select().from(versions).where(eq(versions.pageId, page("Audit").id));
    expect(audited!.createdAt.toISOString()).toBe("2026-07-01T09:00:00.000Z");
    expect(ndaDoc.clientMeta?.pairedWith).toBe(ndaPdf.id);
    expect(ndaPdf.clientMeta?.pairedWith).toBe(ndaDoc.id);
    expect(r.pairs).toBe(1);
    // H8: a doc and its file, paired by this run, are one document; the doc is never a rendition.
    expect(ndaPdf.renditionOf).toBe(ndaDoc.id);
    expect(ndaDoc.renditionOf).toBeNull();
    expect(r.renditions).toBe(1);
    const [trail] = await db().select().from(audit).where(and(eq(audit.organisationId, org.id), eq(audit.action, "import.client_plan")));
    expect(trail).toMatchObject({ actorId: admin.id, detail: { clients: { cmp_acme: { pages: 6, versions: 7 } } } });

    const skipped = Object.fromEntries(r.skipped.map((s) => [path.basename(s.path), s.reason]));
    expect(skipped).toEqual({
      "changed.md": expect.stringMatching(/changed since the plan was made/),
      "missing.pdf": expect.stringMatching(/not there/),
      "review.pdf": expect.stringMatching(/review: versions or cuts\?/),
      "b.md": expect.stringMatching(/cannot edit/),
      "conf.md": expect.stringMatching(/confidential, and its client space is readable by every member/),
    });
    expect(r.refusals).toEqual([{ client: "Acme", path: path.join(dir, "clients", "acme", "src/"), rule: "source-tree", reason: "a code repository", credentialFiles: [".env"] }]);
    expect(r.planSkips).toEqual({ "image-set": 1, "stays-in-git": 1 });
    expect(r.noClient).toBe(1);
    // Nothing went into the space the admin cannot edit, and no space was made for a company with nothing to import.
    const [beta] = await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.linkedRecordId, "cmp_beta")));
    expect(await db().select({ id: pages.id }).from(pages).where(eq(pages.spaceId, beta!.id))).toEqual([]);
    expect(await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.linkedRecordId, "cmp_gone")))).toEqual([]);
  });

  it("a second run changes nothing", async () => {
    const before = await acmePages();
    const again = await importClientPlan({ importer: admin, plan: await readPlan(planFile), dryRun: false }, { store });
    expect(again).toMatchObject({ ok: true, pairs: 1, renditions: 0 });
    if (!again.ok) return;
    expect(again.clients[0]).toMatchObject({ name: "Acme", space: { outcome: "existing" }, pages: 0, versions: 0, folders: 0, upToDate: 6 });
    const after = await acmePages();
    expect(after.all.map((p) => [p.id, p.clientMeta]).sort()).toEqual(before.all.map((p) => [p.id, p.clientMeta]).sort());
    expect(real.clients[0]!.versions).toBe(7);
  });

  it("only a manager imports", async () => {
    expect(await importClientPlan({ importer: member, plan: await readPlan(planFile), dryRun: true }, { store })).toMatchObject({ ok: false, reason: "forbidden" });
  });
});

describe("the client-material importer beside the git importer's client spaces", () => {
  const imp = { action: "import", rule: "import", reason: "client material", audience: "internal", confidential: false };
  // One company's plan, with one doc for it, written fresh into a temporary folder.
  const planFor = (name: string) => {
    const dir = tempDir();
    const bytes = Buffer.from(`${name}'s brief.\n`);
    mkdirSync(path.join(dir, "clients", "c"), { recursive: true });
    writeFileSync(path.join(dir, "clients", "c", "brief.md"), bytes);
    const file = path.join(dir, "plan.json");
    writeFileSync(file, JSON.stringify({
      format: "fennec-client-import-plan", version: 1, createdAt: "2026-10-22T05:45:55.671Z", roots: [path.join(dir, "clients")],
      groups: [{ root: path.join(dir, "clients"), folder: "c", companyId: `cmp_${name.toLowerCase()}`, companyName: name, dealId: null, files: [{ ...imp, path: "brief.md", sizeBytes: bytes.length, sha256: sha(bytes), title: "Brief" }] }],
    }));
    return file;
  };
  const named = (orgId: string, name: string) => db().select().from(spaces).where(and(eq(spaces.organisationId, orgId), eq(spaces.name, name)));

  it("adopts an unlinked client space of the company's name and links it, never making a second", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    // As the git importer leaves it (Appendix A.1): a client space by name, linked to no company.
    await seedSpace(org, { kind: "client", visibility: "org", members: [[admin.id, "manage"]], name: "Delta" });
    const report = await importClientPlan({ importer: admin, plan: await readPlan(planFor("Delta")), dryRun: false }, { store });
    expect(report).toMatchObject({ ok: true });
    if (!report.ok) return;
    expect(report.clients[0]).toMatchObject({ name: "Delta", space: { outcome: "existing", note: expect.stringContaining("linked") }, pages: 1 });
    const rows = await named(org.id, "Delta");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.linkedRecordId).toBe("cmp_delta");
  });

  it("goes to whichever type a manager linked to Fennec companies (0043), and refuses the plan while none is", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    await defineSpaceType(db(), admin, { key: "clients", link: null });
    expect(await importClientPlan({ importer: admin, plan: await readPlan(planFor("Foxtrot")), dryRun: true }, { store })).toEqual({
      ok: false,
      reason: "forbidden",
      message: expect.stringMatching(/No space type here is linked to Fennec companies/),
    });
    await defineSpaceType(db(), admin, { singular: "Account", plural: "Accounts", look: "face", link: { app: "fennec", recordType: "company" }, forOneParty: true, defaultVisibility: "org" });
    const report = await importClientPlan({ importer: admin, plan: await readPlan(planFor("Foxtrot")), dryRun: false }, { store });
    expect(report).toMatchObject({ ok: true, clients: [{ name: "Foxtrot", space: { outcome: "created", visibility: "org" } }] });
    const [row] = await named(org.id, "Foxtrot");
    expect(row).toMatchObject({ typeId: (await spaceTypeBy(db(), org.id, { key: "accounts" }))!.id, linkedRecordId: "cmp_foxtrot" });
  });

  it("refuses rather than guess when two unlinked client spaces share the name", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    for (let i = 0; i < 2; i++) await seedSpace(org, { kind: "client", visibility: "org", members: [[admin.id, "manage"]], name: "Echo" });
    const report = await importClientPlan({ importer: admin, plan: await readPlan(planFor("Echo")), dryRun: false }, { store });
    expect(report).toMatchObject({ ok: true });
    if (!report.ok) return;
    expect(report.clients[0]).toMatchObject({ space: { outcome: "refused" }, pages: 0 });
    expect((await named(org.id, "Echo")).every((s) => s.linkedRecordId === null)).toBe(true);
  });
});
