import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { setBrainIdentity } from "@/lib/brain/identity";
import { orgSwitches, setOrgBrain, setSpaceBrain, spaceChoices } from "@/lib/brain/settings";
import { getDb, pgClient } from "@/lib/db/client";
import { audit, brainMomentOn, brainOrgSettings, brainSettings, mirrors, organisations, pages, roomPresets, spaces, spaceTypes } from "@/lib/db/schema";
import { setDefaultManager } from "@/lib/integrations/fennec/settings";
import { setMirror } from "@/lib/mirror/config";
import { setOrganisationDefaults } from "@/lib/notifications/defaults";
import { setBrand, setBrandLogo } from "@/lib/render/brand";
import { addRoomType, setRoomTypeOffered, setUsualRoomType } from "@/lib/rooms/room-types";
import { setPreset, setPresetTerms, setRoomsMayShow } from "@/lib/rooms/rooms";
import { defineSpaceType, listSpaceTypes } from "@/lib/spaces/types";
import { createSpace, setAiWritesDirectly, setAllowOutsideSharing, setGraphColour, setSpaceCollaboration, setSpaceLook } from "@/lib/spaces/write";
import { setSpaceQuota } from "@/lib/files/quota";
import { askOn, setAskOn, setAskReads, setSuiteLinks } from "@/lib/suite/settings";
import { setTemplateScope } from "@/lib/templates/mark";
import { hybridOn, setHybridOn, setSpaceHybrid } from "@/lib/search/hybrid-settings";
import { addStarterTemplates } from "@/lib/templates/starters";
import { doc } from "@/lib/templates/test-fixtures";
import { call, ctxOf, key } from "@/lib/mcp/test-calls";
import { seedOrg, seedPerson, type Org } from "@/lib/test/shell-factories";
import { AI_WIDENING_OPTIONS, applySetup, NEEDS_A_PERSON, NEEDS_A_PERSON_FOR } from "./apply";
import { configuration, differences } from "./compare";
import { parseSetup, SetupRefusal, type Setup } from "./format";
import { exportSetup } from "./read";

/**
 * The setup file (build phase release 6, item 1): a fresh install configured on its screens exports one, a second fresh
 * install applies it and reads back the same file; applying never deletes; over MCP a switch that lets AI do more is
 * skipped and said; and a file this Library cannot read is refused with why.
 */

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const db = () => getDb();
const fileOf = async (viewer: Awaited<ReturnType<typeof seedPerson>>) => {
  const { setup } = await exportSetup(db(), viewer);
  // As a downloaded file travels: text, read back.
  return JSON.parse(JSON.stringify({ ...setup, exportedAt: undefined })) as Setup;
};
/** Every line `scripts/setup-compare.ts` would print as a difference between two organisations' configuration. */
const unlike = async (a: Org, b: Org) => differences(await configuration(pgClient(), a.domain), await configuration(pgClient(), b.domain)).flatMap((d) => d.lines.map((l) => `${d.part}${l}`));

/** An install shaped on its screens, every part of a setup set to something other than its default. */
async function shapedInstall() {
  const org = await seedOrg();
  const admin = await seedPerson(org, { role: "admin", name: "Ada Admin" });
  const manager = await seedPerson(org, { name: "Mo Manager" });
  await defineSpaceType(db(), admin, { key: "matters", singular: "Matter", plural: "Matters", look: "emoji", emoji: "⚖️", agents: "read", defaultVisibility: "admins", columns: ["pages", "updated"] });
  await defineSpaceType(db(), admin, { key: "clients", agents: "suggest", railCap: 4 });
  const handbook = await createSpace(db(), admin, { name: "Handbook", type: "team", visibility: "org" });
  const northwind = await createSpace(db(), admin, { name: "Northwind", type: "clients", linkedRecordId: "cmp_northwind" });
  const matter = await createSpace(db(), admin, { name: "Acme lease", type: "matters" });
  const docs = await createSpace(db(), admin, { name: "Docs", kind: "mirrored", visibility: "private" });
  await setSpaceCollaboration(db(), admin, handbook.id, { commentsFrom: "editors", reviewAsks: "managers" });
  await setSpaceLook(db(), admin, handbook.id, { emoji: "📘", hue: "jade" });
  await setGraphColour(db(), admin, handbook.id, 3);
  await setSpaceQuota(db(), admin, handbook.id, 500);
  await setAllowOutsideSharing(db(), admin, handbook.id, true);
  await setRoomsMayShow(db(), admin, handbook.id, true);
  await setAiWritesDirectly(db(), admin, northwind.id, true);
  await setAskReads(db(), admin, matter.id, false);
  // A path on this box that is not there: the run setMirror queues fails at once and never reaches a network, so a
  // later test leasing every mirror job in the database (lib/mirror/mirror.int.test.ts) is not held up by it.
  await setMirror(db(), admin, docs.id, { repository: "/nonexistent/northwind/handbook.git", branch: "main", paths: ["docs/**", "README.md"], readersChosen: false });
  const root = await doc(admin, handbook.id, "Meeting notes", "# Meeting\n\nWho came, what we decided.");
  await doc(admin, handbook.id, "Actions", "- [ ] Someone does something", { parentId: root });
  await setTemplateScope(db(), admin, root, "organisation");
  const nda = await doc(admin, handbook.id, "Mutual NDA", "Both sides keep it to themselves.");
  await setPreset(db(), admin, "deal", { name: "Client deal", description: "A deal with one client.", verifyEveryVisit: true, downloads: false, watermark: true, print: false, expiryDays: 30, retentionDays: 365 });
  await setPresetTerms(db(), admin, "deal", nda);
  // 0098: one of the organisation's own room types, the one new rooms start from, and one of the four hidden.
  const board = await addRoomType(db(), admin, { name: "Board papers", description: null, verifyEveryVisit: false, downloads: false, watermark: true, print: false, expiryDays: null, retentionDays: 90 });
  await setUsualRoomType(db(), admin, board);
  await setRoomTypeOffered(db(), admin, "investor", false);
  await setBrand(db(), admin, { name: "Northwind Traders", accent: "#336699", paper: "Letter" });
  await setBrandLogo(db(), admin, PNG);
  await setAskOn(db(), admin, false);
  // Hybrid search (0052): on by default for an install made after it, so off is what an admin chose here.
  await setHybridOn(db(), admin, false);
  await setSpaceHybrid(db(), admin, handbook.id, false);
  await setOrganisationDefaults(db(), admin, { digestHour: 7, timeZone: "Europe/London", choices: { mention: { inbox: true, email: "now" }, watch: { inbox: false, email: "off" } }, waitingEvery: "daily", waitingOverdueDays: 5 });
  await setSuiteLinks(db(), admin, "fennec", true);
  await setDefaultManager(db(), admin, manager.id);
  return { org, admin, manager, handbook, northwind, matter, docs };
}

describe("the setup file", () => {
  let a: Awaited<ReturnType<typeof shapedInstall>>;
  let file: Setup;
  /** The same file without the one part that names a person of the first install. */
  let portable: Setup;
  beforeAll(async () => {
    a = await shapedInstall();
    file = await fileOf(a.admin);
    portable = { ...file, fennec: null };
  });

  it("carries every part, keyed by what never changes, and nothing secret", () => {
    expect(file.format).toBe("library-setup");
    expect(file.spaceTypes.map((t) => t.key).sort()).toEqual(["clients", "matters", "team"]);
    expect(file.spaceTypes.find((t) => t.key === "matters")).toMatchObject({ agents: "read", look: "emoji", emoji: "⚖️", defaultVisibility: "admins" });
    expect(file.spaces.map((s) => s.slug)).toEqual([a.handbook.slug, a.northwind.slug, a.matter.slug, a.docs.slug].sort());
    expect(file.spaces.find((s) => s.slug === a.northwind.slug)).toMatchObject({ type: "clients", linkedRecord: "cmp_northwind", aiWritesDirectly: true });
    expect(file.spaces.find((s) => s.slug === a.docs.slug)!.mirror).toEqual({ repository: "/nonexistent/northwind/handbook.git", branch: "main", paths: ["docs/**", "README.md"] });
    expect(file.templates).toEqual([
      {
        space: a.handbook.slug,
        scope: "organisation",
        active: true,
        page: { title: "Meeting notes", key: null, folder: false, markdown: "# Meeting\n\nWho came, what we decided.", pages: [{ title: "Actions", key: null, folder: false, markdown: "- [ ] Someone does something", pages: [] }] },
      },
    ]);
    expect(file.roomPresets).toEqual([
      expect.objectContaining({ kind: "deal", name: "Client deal", terms: { space: a.handbook.slug, key: null, title: "Mutual NDA" }, hidden: false, usual: false }),
      // One of the four, hidden: the row hiding it made carries its starting values.
      expect.objectContaining({ kind: "investor", name: "Investor or board room", hidden: true, usual: false }),
      // The organisation's own, by its kind, which the other install takes as it is.
      expect.objectContaining({ kind: expect.stringMatching(/^own-[a-z0-9]{12}$/), name: "Board papers", downloads: false, watermark: true, retentionDays: 90, hidden: false, usual: true }),
    ]);
    expect(file.fennec).toEqual({ defaultManager: a.manager.email });
    expect(file.suiteLinks).toEqual({ fennec: true });
    expect(file.search).toEqual({ hybrid: false });
    // A space's switch as its managers set it, and unset (on) left unset.
    expect(file.spaces.find((s) => s.slug === a.handbook.slug)!.hybridSearch).toBe(false);
    expect(file.spaces.find((s) => s.slug === a.northwind.slug)!.hybridSearch).toBeNull();
    // No row id, no secret: nothing in the file names a row of this install, a mirror's webhook secret or a member.
    const text = JSON.stringify(file);
    // (The fixtures' addresses are made from their person's id, so the one person the file names is taken out first.)
    expect(text.replace(a.manager.email, "")).not.toMatch(/"(spc|pge|ver|usr|spt|aud)_/);
    expect(text).not.toContain(a.admin.email);
    expect(parseSetup(file)).toEqual(file);
  });

  it("rebuilds the same configuration on a second fresh install, previewed first, and changes nothing the second time", async () => {
    const org: Org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    // The person the file names manages Fennec's spaces on the other install too: someone here with that address cannot exist (addresses are one install's), so the file says this one's.
    const named = await seedPerson(org);
    const mine = { ...file, fennec: { defaultManager: named.email } };
    const before = await fileOf(admin);

    const preview = await applySetup(db(), admin, mine, { dryRun: true, by: "screen" });
    expect(preview.dryRun).toBe(true);
    expect(preview.summary.spaces).toEqual({ added: 4 });
    expect(preview.summary.spaceTypes).toMatchObject({ added: 1, changed: 1 });
    expect(preview.summary.templates).toEqual({ added: 1 });
    expect(await fileOf(admin)).toEqual(before);

    const applied = await applySetup(db(), admin, mine, { dryRun: false, by: "screen" });
    expect(applied.changes.filter((c) => c.kind === "kept" || c.kind === "skipped")).toEqual([]);
    // The deal preset's NDA is a page, which no setup carries: until one is written here, the preset has none, and says so.
    expect(applied.warnings).toContainEqual(expect.stringMatching(/NDA of the room type Client deal, Mutual NDA in .* is not here/));
    const handbook = (await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.slug, a.handbook.slug))))[0]!;
    await doc(admin, handbook.id, "Mutual NDA", "Both sides keep it to themselves.");
    const withNda = await applySetup(db(), admin, mine, { dryRun: false, by: "screen" });
    expect(withNda.changes).toEqual([{ part: "roomPresets", key: "deal", kind: "changed", detail: "terms" }]);
    expect(await fileOf(admin)).toEqual(mine);

    const again = await applySetup(db(), admin, mine, { dryRun: false, by: "screen" });
    expect(again.changes).toEqual([]);
    // A file written before hybrid search joined it has neither switch: it leaves both as they are, here both on,
    // which the file it came from has off, so a reading of "absent" as off would change them.
    await setHybridOn(db(), admin, true);
    await setSpaceHybrid(db(), admin, handbook.id, true);
    const older = { ...mine, search: undefined, spaces: mine.spaces.map(({ hybridSearch: _h, ...s }) => s) };
    expect((await applySetup(db(), admin, older, { dryRun: false, by: "screen" })).changes).toEqual([]);
    expect(await hybridOn(db(), org.id)).toBe(true);
    expect((await db().select({ on: spaces.hybridSearch }).from(spaces).where(eq(spaces.id, handbook.id)))[0]!.on).toBe(true);
  });

  it("never deletes: a type, a space, a template or a preset the file leaves out stays, and a template it archives keeps its pages", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    await applySetup(db(), admin, portable, { dryRun: false, by: "cli" });
    await defineSpaceType(db(), admin, { key: "projects", singular: "Project", plural: "Projects" });
    const extra = await createSpace(db(), admin, { name: "Not in the file", type: "projects" });
    const own = await doc(admin, extra.id, "Our own template", "Ours.");
    await setTemplateScope(db(), admin, own, "space");
    await setPreset(db(), admin, "investor", { name: "Board", description: null, verifyEveryVisit: false, downloads: true, watermark: false, print: true, expiryDays: null, retentionDays: null });
    const counts = async () => ({
      types: (await db().select({ n: count() }).from(spaceTypes).where(eq(spaceTypes.organisationId, org.id)))[0]!.n,
      spaces: (await db().select({ n: count() }).from(spaces).where(eq(spaces.organisationId, org.id)))[0]!.n,
      pages: (await db().select({ n: count() }).from(pages).where(and(eq(pages.organisationId, org.id), isNull(pages.trashedAt))))[0]!.n,
      presets: (await db().select({ n: count() }).from(roomPresets).where(eq(roomPresets.organisationId, org.id)))[0]!.n,
      mirrors: (await db().select({ n: count() }).from(mirrors).where(eq(mirrors.organisationId, org.id)))[0]!.n,
    });
    const was = await counts();

    // A file that names almost nothing, and marks the one template it names archived.
    const archived: Setup = { ...portable, spaceTypes: [], spaces: [], roomPresets: [], templates: file.templates.map((t) => ({ ...t, active: false })) };
    const result = await applySetup(db(), admin, archived, { dryRun: false, by: "screen" });
    expect(result.changes.filter((c) => c.part === "templates")).toEqual([expect.objectContaining({ kind: "archived" })]);
    expect(await counts()).toEqual(was);
    const [template] = await db().select({ scope: pages.templateScope }).from(pages).where(and(eq(pages.organisationId, org.id), eq(pages.title, "Meeting notes")));
    expect(template!.scope).toBeNull();
    const [ours] = await db().select({ scope: pages.templateScope }).from(pages).where(eq(pages.id, own));
    expect(ours!.scope).toBe("space");
  });

  it("over MCP, lists and skips what stays a person's on screen, saying why, and applies the rest, a type's reach included", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    await applySetup(db(), admin, portable, { dryRun: false, by: "cli" });
    // What a person narrowed here since, which the file would widen again.
    const handbook = file.spaces.find((s) => s.type === "team" && s.kind === "shared")!;
    const northwind = file.spaces.find((s) => s.type === "clients")!;
    const matter = file.spaces.find((s) => s.type === "matters")!;
    const [hb] = await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.slug, handbook.slug)));
    const [nw] = await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.slug, northwind.slug)));
    await setAllowOutsideSharing(db(), admin, hb!.id, false);
    await setAiWritesDirectly(db(), admin, nw!.id, false);
    await defineSpaceType(db(), admin, { key: "clients", agents: "read" });
    await setAskOn(db(), admin, false);
    const wider: Setup = {
      ...portable,
      ask: { on: true },
      // Hybrid search back on, for the organisation and for the handbook its file switched off: what reaches the embedding
      // model. Over MCP the organisation's applies (founder); the handbook's is its managers'.
      search: { hybrid: true },
      // Matters read only by admins here: the file opens it to everyone, and narrows Northwind to admins.
      spaces: file.spaces.map((s) =>
        s.slug === matter.slug ? { ...s, askReads: true, commentsFrom: "editors", visibility: "org" as const } : s.slug === handbook.slug ? { ...s, hybridSearch: true } : s.slug === northwind.slug ? { ...s, visibility: "admins" as const } : s,
      ),
    };

    const r = await call(ctxOf({ ...admin, role: "admin" }), "apply_configuration", { configuration: wider, dry_run: false, idempotency_key: key() });
    expect(r.isError).toBeFalsy();
    const skipped = (r.data.changes as Array<{ part: string; key: string; kind: string; detail: string }>).filter((c) => c.kind === "skipped");
    expect(skipped.map((c) => [c.part, c.key]).sort()).toEqual(
      [
        ["ask", "ask"],
        ["spaces", handbook.slug],
        ["spaces", handbook.slug],
        ["spaces", matter.slug],
        ["spaces", matter.slug],
        ["spaces", northwind.slug],
      ].sort(),
    );
    for (const c of skipped) expect(c.detail).toContain("never over MCP");
    expect(skipped.find((c) => c.key === northwind.slug)!.detail).toBe(NEEDS_A_PERSON('"AI edits save at once"'));
    // Skipped stays as it was; the rest applied.
    const [now] = await db().select({ aiw: spaces.aiWritesDirectly }).from(spaces).where(eq(spaces.id, nw!.id));
    expect(now!.aiw).toBe(false);
    const [type] = await db().select({ agents: spaceTypes.agents }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, org.id), eq(spaceTypes.key, "clients")));
    // What AI may do in a type is the manager's over MCP too, as on screen (product owner).
    expect(type!.agents).toBe(file.spaceTypes.find((t) => t.key === "clients")!.agents);
    expect(type!.agents).not.toBe("read");
    const [m] = await db().select({ comments: spaces.commentsFrom, ask: spaces.askReads, visibility: spaces.visibility }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.slug, matter.slug)));
    expect(m).toEqual({ comments: "editors", ask: false, visibility: "admins" });
    expect(skipped.find((c) => c.key === matter.slug && c.detail.startsWith("Opening it"))!.detail).toBe(NEEDS_A_PERSON_FOR("Opening it to everyone in the organisation (only managers read it now)", "widens who reads it"));
    // Narrowing who reads a space always applies.
    expect((await db().select({ visibility: spaces.visibility }).from(spaces).where(eq(spaces.id, nw!.id)))[0]!.visibility).toBe("admins");
    // Hybrid search on for the organisation, as set_hybrid_search would switch it; the handbook its file switched off stays off.
    expect(await hybridOn(db(), org.id)).toBe(true);
    expect((await db().select({ on: spaces.hybridSearch }).from(spaces).where(eq(spaces.id, hb!.id)))[0]!.on).toBe(false);

    // A person applying the same file on screen takes them.
    const screen = await applySetup(db(), admin, wider, { dryRun: false, by: "screen" });
    expect(screen.changes.filter((c) => c.kind === "skipped" || c.kind === "kept")).toEqual([]);
    const [after] = await db().select({ aiw: spaces.aiWritesDirectly }).from(spaces).where(eq(spaces.id, nw!.id));
    expect(after!.aiw).toBe(true);
    const [hybrid] = await db().select({ on: spaces.hybridSearch }).from(spaces).where(eq(spaces.id, hb!.id));
    expect(hybrid!.on).toBe(true);
    expect((await db().select({ visibility: spaces.visibility }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.slug, matter.slug))))[0]!.visibility).toBe("org");
    expect((await fileOf(admin)).search).toEqual({ hybrid: true });
  });

  it("over MCP is a manager's, a dry run by default, and a retry applies nothing twice", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const member = await seedPerson(org);
    // Refused in release 2's one shape: an admin can, and the admins are named (lib/mcp/refusals.ts).
    const refusedExport = (await call(ctxOf(member), "export_configuration")).data;
    expect(refusedExport).toMatchObject({ error: "forbidden", who: { role: "admins", people: [{ email: admin.email }] } });
    expect(refusedExport.message).toMatch(/Who can: a manager/);
    expect((await call(ctxOf(member), "apply_configuration", { configuration: file, idempotency_key: key() })).data).toMatchObject({ error: "forbidden", who: { role: "admins" } });

    const as = ctxOf({ ...admin, role: "admin" });
    const exported = await call(as, "export_configuration");
    expect(exported.data.configuration.format).toBe("library-setup");
    expect(exported.data.left_out).toEqual([]);

    const dry = await call(as, "apply_configuration", { configuration: portable, idempotency_key: key() });
    expect(dry.data.dry_run).toBe(true);
    expect(dry.data.summary.spaces).toMatchObject({ added: 4 });
    expect((await db().select({ n: count() }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.kind, "shared"))))[0]!.n).toBe(0);

    const k = key();
    const first = await call(as, "apply_configuration", { configuration: portable, dry_run: false, idempotency_key: k });
    expect(first.data.summary.spaces.added).toBe(4);
    const retry = await call(as, "apply_configuration", { configuration: portable, dry_run: false, idempotency_key: k });
    expect(retry.data.replayed).toBe(true);
    expect(retry.data.changes.filter((c: { kind: string }) => c.kind !== "skipped")).toEqual([]);
    const other = await call(as, "apply_configuration", { configuration: { ...portable, ask: { on: true } }, dry_run: false, idempotency_key: k });
    expect(other.data.error).toBe("idempotency-key-reused");
  });

  it("refuses a file it cannot read, saying why, and changes nothing", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const refusal = async (input: unknown) => {
      try {
        await applySetup(db(), admin, input, { dryRun: false, by: "screen" });
      } catch (e) {
        expect(e).toBeInstanceOf(SetupRefusal);
        return (e as Error).message;
      }
      throw new Error("not refused");
    };
    expect(await refusal("{ not json")).toMatch(/not JSON/);
    expect(await refusal({ format: "fennec-setup", version: 1 })).toMatch(/not a Vulpes setup: its format is "fennec-setup"/);
    expect(await refusal({ ...file, version: 2 })).toMatch(/version 2, written by a newer Vulpes; this one reads version 1/);
    expect(await refusal({ ...file, rooms: [] })).toMatch(/rooms is not part of version 1/);
    expect(await refusal({ ...file, spaces: [{ ...file.spaces[0], visibility: "everyone" }] })).toMatch(/spaces\.0\.visibility: a visibility is org, admins or private/);
    expect(await refusal({ ...file, spaceTypes: [file.spaceTypes[0], file.spaceTypes[0]] })).toMatch(/names the space type .* twice/);
    expect((await db().select({ n: count() }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.kind, "shared"))))[0]!.n).toBe(0);
    const viaMcp = await call(ctxOf({ ...admin, role: "admin" }), "apply_configuration", { configuration: { ...file, version: 2 }, idempotency_key: key() });
    expect(viaMcp.data).toMatchObject({ error: "invalid-argument" });
  });

  it("over MCP, writes a template's pages only where AI may save, and says so where it may not", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const onlyTemplates: Setup = { ...portable, spaces: file.spaces.filter((s) => s.type === "matters"), templates: file.templates.map((t) => ({ ...t, space: file.spaces.find((s) => s.type === "matters")!.slug })) };
    // Matters let AI only read: the template's pages would be an AI write there.
    const r = await call(ctxOf({ ...admin, role: "admin" }), "apply_configuration", { configuration: onlyTemplates, dry_run: false, idempotency_key: key() });
    const t = (r.data.changes as Array<{ part: string; kind: string; detail: string }>).find((c) => c.part === "templates")!;
    expect(t.kind).toBe("skipped");
    expect(t.detail).toMatch(/AI only reads in Matters/);
    expect((await db().select({ n: count() }).from(pages).where(and(eq(pages.organisationId, org.id), eq(pages.title, "Meeting notes"))))[0]!.n).toBe(0);
  });
});

describe("the setup file and hybrid search (0052)", () => {
  it("from an install made before 0052 that nobody switched, says it is off, so a new install applying it leaves it off", async () => {
    const org = await seedOrg();
    await db().execute(sql`UPDATE organisations SET created_at = (SELECT applied_at FROM schema_migrations WHERE name = '0052_hybrid_search.sql') - interval '1 day' WHERE id = ${org.id}`);
    const admin = await seedPerson(org, { role: "admin" });
    expect(await hybridOn(db(), org.id)).toBe(false);
    const file = await fileOf(admin);
    expect(file.search).toEqual({ hybrid: false });

    const other = await seedOrg();
    const otherAdmin = await seedPerson(other, { role: "admin" });
    expect(await hybridOn(db(), other.id)).toBe(true);
    // Switching it off always applies, over MCP too.
    expect((await applySetup(db(), otherAdmin, file, { dryRun: false, by: "mcp" })).changes).toContainEqual({ part: "search", key: "hybrid", kind: "changed", detail: "off" });
    expect(await hybridOn(db(), other.id)).toBe(false);
    expect(await unlike(org, other)).toEqual([]);

    // One made after 0052 that nobody switched says nothing: it does what a new install does.
    const fresh = await seedOrg();
    expect((await fileOf(await seedPerson(fresh, { role: "admin" }))).search).toBeNull();
  });

  it("over MCP, switches it on as set_hybrid_search does (founder, 11 Nov 2026), saying what is sent; Ask in the same file is still a person's", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    await setHybridOn(db(), admin, false);
    await setAskOn(db(), admin, false);
    const file: Setup = { ...(await fileOf(admin)), search: { hybrid: true }, ask: { on: true } };

    const r = await call(ctxOf({ ...admin, role: "admin" }), "apply_configuration", { configuration: file, dry_run: false, idempotency_key: key() });
    const changes = r.data.changes as Array<{ part: string; key: string; kind: string; detail?: string }>;
    const hybrid = changes.find((c) => c.part === "search" && c.key === "hybrid");
    expect(hybrid?.kind).toBe("changed");
    // What switching it on sends, and where, in the report the agent reads.
    expect(hybrid?.detail).toMatch(/^on\. /);
    for (const words of ["section by section", "confidential pages and personal spaces included", "Foxden Admin's gateway", "embedding provider Admin names", "each search", "Pages in the trash and credential-flagged versions are never sent"]) {
      expect(hybrid?.detail).toContain(words);
    }
    expect(await hybridOn(db(), org.id)).toBe(true);
    // Another switch that lets AI do more, in the same file, is still skipped for a person.
    expect(changes).toContainEqual({ part: "ask", key: "ask", kind: "skipped", detail: NEEDS_A_PERSON("Switching Ask on") });
    expect(await askOn(db(), org.id)).toBe(false);
  });
});

describe("the setup file and a space type's method (release 5, 0062)", () => {
  it("carries a type's starting template by its space and key or title, and its staleness, leaving an unset one unset", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const handbook = await createSpace(db(), admin, { name: "Handbook", type: "team", visibility: "org" });
    const brief = await doc(admin, handbook.id, "Client brief", "# Brief\n\nWho they are.");
    await setTemplateScope(db(), admin, brief, "organisation");
    await defineSpaceType(db(), admin, { key: "clients", startingTemplateId: brief, staleAfterDays: 30 });
    const file = await fileOf(admin);
    expect(file.spaceTypes.find((t) => t.key === "clients")).toMatchObject({ startingTemplate: { space: handbook.slug, key: null, title: "Client brief" }, staleAfterDays: 30 });
    // Unset reads as 180 on the install, and stays unset in the file, so an export never pins today's default.
    expect(file.spaceTypes.find((t) => t.key === "team")).toMatchObject({ startingTemplate: null, staleAfterDays: null });

    // A second fresh install: the template the type names arrives with the file, then the type names it.
    const other = await seedOrg();
    const otherAdmin = await seedPerson(other, { role: "admin" });
    const preview = await applySetup(db(), otherAdmin, file, { dryRun: true, by: "screen" });
    expect(preview.changes).toContainEqual({ part: "spaceTypes", key: "clients", kind: "changed", detail: "startingTemplate" });
    const applied = await applySetup(db(), otherAdmin, file, { dryRun: false, by: "mcp" });
    // Neither lets AI do more, so neither is skipped over MCP.
    expect(applied.changes.filter((c) => c.part === "spaceTypes" && c.kind === "skipped")).toEqual([]);
    const [clients] = await db().select().from(spaceTypes).where(and(eq(spaceTypes.organisationId, other.id), eq(spaceTypes.key, "clients")));
    const [copy] = await db().select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, other.id), eq(pages.title, "Client brief"), isNull(pages.trashedAt)));
    expect(clients).toMatchObject({ startingTemplateId: copy!.id, staleAfterDays: 30 });
    const [team] = await db().select().from(spaceTypes).where(and(eq(spaceTypes.organisationId, other.id), eq(spaceTypes.key, "team")));
    expect(team).toMatchObject({ startingTemplateId: null, staleAfterDays: null });
    expect(await fileOf(otherAdmin)).toEqual(file);
    expect(await unlike(org, other)).toEqual([]);
    expect((await applySetup(db(), otherAdmin, file, { dryRun: false, by: "screen" })).changes).toEqual([]);

    // A file written before release 5 has neither field: it still reads, and leaves both as they are.
    const before = { ...file, spaceTypes: file.spaceTypes.map(({ startingTemplate: _s, staleAfterDays: _d, ...t }) => t) };
    expect((await applySetup(db(), otherAdmin, before, { dryRun: false, by: "screen" })).changes).toEqual([]);
    const [still] = await db().select().from(spaceTypes).where(and(eq(spaceTypes.organisationId, other.id), eq(spaceTypes.key, "clients")));
    expect(still).toMatchObject({ startingTemplateId: copy!.id, staleAfterDays: 30 });
  });

  it("leaves out a type's template the exporting admin cannot open, says so, and applying the file keeps the install's own", async () => {
    const org = await seedOrg();
    const ada = await seedPerson(org, { role: "admin", name: "Ada Admin" });
    const bea = await seedPerson(org, { role: "admin", name: "Bea Admin" });
    // Ada's private space, which Bea, an admin too, cannot open, holds the template Clients starts from and follows.
    const vault = await createSpace(db(), ada, { name: "Vault", type: "team", visibility: "private" });
    const brief = await doc(ada, vault.id, "Client brief", "# Brief\n\nWho they are.");
    await setTemplateScope(db(), ada, brief, "organisation");
    await defineSpaceType(db(), ada, { key: "clients", startingTemplateId: brief, instructionsTemplateId: brief });

    const { setup, leftOut } = await exportSetup(db(), bea);
    const file = JSON.parse(JSON.stringify(setup)) as Setup;
    const clients = file.spaceTypes.find((t) => t.key === "clients")!;
    // Neither is in the file, not even as null (none), and the note beside it says why.
    expect(Object.keys(clients)).not.toContain("startingTemplate");
    expect(Object.keys(clients)).not.toContain("instructions");
    expect(leftOut).toEqual(
      expect.arrayContaining([
        "The starting template of Clients, which is in a space you cannot open: choose it again on Settings, Space types.",
        "The instructions for agents of Clients, which is in a space you cannot open: choose it again on Settings, Space types.",
      ]),
    );
    const applied = await applySetup(db(), bea, file, { dryRun: false, by: "screen" });
    expect(applied.changes.filter((c) => c.part === "spaceTypes" && c.key === "clients")).toEqual([]);
    const [row] = await db().select().from(spaceTypes).where(and(eq(spaceTypes.organisationId, org.id), eq(spaceTypes.key, "clients")));
    expect(row).toMatchObject({ startingTemplateId: brief, instructionsTemplateId: brief });
  });
});

describe("the setup file and the brain (0064)", () => {
  it("carries what a manager and a space's managers set, rebuilds it on a fresh install after an exact preview, and compares alike, a type's method included", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const handbook = await createSpace(db(), admin, { name: "Handbook", type: "team", visibility: "org" });
    const notes = await createSpace(db(), admin, { name: "Notes", type: "team", visibility: "org" });
    await setOrgBrain(db(), admin, "garden", { on: false });
    await setOrgBrain(db(), admin, "brief", { cap: 8, options: { folder: "Before the call", leadMinutes: 30 } });
    await setOrgBrain(db(), admin, "followup", { options: { quietHours: 12 } });
    await setSpaceBrain(db(), admin, handbook.id, "listen", false);
    await setSpaceBrain(db(), admin, notes.id, "brief", true);
    // A type's method (release 5) beside it, which the compare reads from its tables as well.
    const brief = await doc(admin, handbook.id, "Client brief", "# Brief");
    await setTemplateScope(db(), admin, brief, "organisation");
    await defineSpaceType(db(), admin, { key: "clients", startingTemplateId: brief, staleAfterDays: 30 });
    // The agent it acts as is one of this install's people, never configuration.
    const agent = await seedPerson(org, { kind: "agent", name: "Brain" });
    await setBrainIdentity(db(), admin, agent.id);

    const file = await fileOf(admin);
    // Call notes were never set, and do what a fresh install's do: left out, as is every cap nobody set.
    expect(file.brain).toEqual({
      parts: { followup: { on: true, options: { quietHours: 12 } }, brief: { on: true, cap: 8, options: { folder: "Before the call", leadMinutes: 30 } }, garden: { on: false } },
      spaces: { [handbook.slug]: { listen: false }, [notes.slug]: { brief: true } },
    });
    expect(JSON.stringify(file)).not.toContain(agent.id);
    expect(JSON.stringify(file)).not.toContain(agent.email);

    const other = await seedOrg();
    const otherAdmin = await seedPerson(other, { role: "admin" });
    // The compare reads the brain from its tables, so until the file is applied it says how they differ.
    expect((await unlike(org, other)).filter((l) => l.startsWith("spaceTypes"))).toEqual([
      "spaceTypes  clients.stale_after_days: a 30, b null",
      `spaceTypes  clients.starting_template: a "${handbook.slug}/Client brief", b null`,
    ]);
    const brainLines = async () => (await unlike(org, other)).filter((l) => l.startsWith("brain"));
    const was = await brainLines();
    expect(was).toEqual([
      "brain  brief.run_cap: a 8, b null",
      'brain  brief.options: a {"folder":"Before the call","leadMinutes":30}, b {}',
      'brain  followup.options: a {"quietHours":12}, b {}',
      "brain  garden.on: a false, b true",
      `brainSpaces  ${handbook.slug}/listen: only in a`,
      `brainSpaces  ${notes.slug}/brief: only in a`,
    ]);
    const preview = await applySetup(db(), otherAdmin, file, { dryRun: true, by: "screen" });
    expect(preview.summary.brain).toEqual({ changed: 5 });
    // A dry run changes nothing.
    expect(await brainLines()).toEqual(was);
    expect(await db().select().from(brainSettings).where(eq(brainSettings.organisationId, other.id))).toEqual([]);
    expect((await orgSwitches(db(), other.id)).garden.on).toBe(true);

    const applied = await applySetup(db(), otherAdmin, file, { dryRun: false, by: "screen" });
    expect(applied.changes.filter((c) => c.kind === "kept" || c.kind === "skipped")).toEqual([]);
    expect(applied.changes.filter((c) => c.part === "brain")).toEqual(preview.changes.filter((c) => c.part === "brain"));
    // Each through Settings, Brain's own call, audited as itself.
    const audited = await db().select({ action: audit.action, n: count() }).from(audit).where(and(eq(audit.organisationId, other.id), inArray(audit.action, ["brain.switch", "brain.space_switch"]))).groupBy(audit.action);
    expect(Object.fromEntries(audited.map((r) => [r.action, r.n]))).toEqual({ "brain.switch": 3, "brain.space_switch": 2 });
    expect((await fileOf(otherAdmin)).brain).toEqual(file.brain);
    expect(await unlike(org, other)).toEqual([]);
    expect((await applySetup(db(), otherAdmin, file, { dryRun: false, by: "screen" })).changes).toEqual([]);
  });

  it("from an install made before 0064, says its unset parts are off, so a fresh install applying it leaves them off", async () => {
    const org = await seedOrg();
    await db().update(organisations).set({ brainOnByDefault: null }).where(eq(organisations.id, org.id));
    const admin = await seedPerson(org, { role: "admin" });
    await setOrgBrain(db(), admin, "listen", { on: true });
    const file = await fileOf(admin);
    expect(file.brain).toEqual({ parts: { listen: { on: true }, followup: { on: false }, brief: { on: false }, garden: { on: false }, page: { on: false }, moments: { on: false } }, spaces: {} });

    const other = await seedOrg();
    const otherAdmin = await seedPerson(other, { role: "admin" });
    await applySetup(db(), otherAdmin, file, { dryRun: false, by: "screen" });
    expect(Object.values(await orgSwitches(db(), other.id)).map((s) => [s.capability, s.on])).toEqual([["listen", true], ["followup", false], ["brief", false], ["garden", false], ["page", false], ["moments", false]]);
    expect(await unlike(org, other)).toEqual([]);
  });

  it("over MCP, a manager switches a part on as on screen (17 Nov 2026); raising a cap is skipped, saying why; switching off and lowering apply", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const handbook = await createSpace(db(), admin, { name: "Handbook", type: "team", visibility: "org" });
    await setOrgBrain(db(), admin, "garden", { on: false });
    await setOrgBrain(db(), admin, "brief", { cap: 3 });
    await setSpaceBrain(db(), admin, handbook.id, "listen", false);
    const file: Setup = {
      ...(await fileOf(admin)),
      brain: { parts: { garden: { on: true }, brief: { cap: 8 }, listen: { cap: 10 }, followup: { on: false } }, spaces: { [handbook.slug]: { listen: true, brief: false } } },
    };

    const r = await call(ctxOf({ ...admin, role: "admin" }), "apply_configuration", { configuration: file, dry_run: false, idempotency_key: key() });
    expect(r.isError).toBeFalsy();
    const brain = (r.data.changes as Array<{ part: string; key: string; kind: string; detail: string }>).filter((c) => c.part === "brain");
    const skipped = brain.filter((c) => c.kind === "skipped");
    expect(skipped.map((c) => c.key)).toEqual(["brief"]);
    expect(skipped[0]!.detail).toBe(NEEDS_A_PERSON('Raising the cap of "Briefings" to 8 steps a run (it is 3)'));
    expect(skipped[0]!.detail).toContain("never over MCP");
    expect(brain.filter((c) => c.kind === "changed")).toEqual([
      { part: "brain", key: "listen", kind: "changed", detail: "cap" },
      { part: "brain", key: "followup", kind: "changed", detail: "off" },
      { part: "brain", key: "garden", kind: "changed", detail: "on" },
      { part: "brain", key: `${handbook.slug}/listen`, kind: "changed", detail: "on" },
      { part: "brain", key: `${handbook.slug}/brief`, kind: "changed", detail: "off" },
    ]);
    const now = await orgSwitches(db(), org.id);
    expect([now.garden.on, now.brief.cap, now.listen.cap, now.followup.on]).toEqual([true, 3, 10, false]);
    expect(await spaceChoices(db(), handbook.id)).toEqual({ listen: true, brief: false });

    // A person applying the same file takes them.
    const screen = await applySetup(db(), admin, file, { dryRun: false, by: "screen" });
    expect(screen.changes.filter((c) => c.kind === "skipped" || c.kind === "kept")).toEqual([]);
    const after = await orgSwitches(db(), org.id);
    expect([after.garden.on, after.brief.cap]).toEqual([true, 8]);
    expect(await spaceChoices(db(), handbook.id)).toEqual({ listen: true, brief: false });
  });

  // One row per option in AI_WIDENING_OPTIONS. Over MCP, turning on (or raising) one that only lets AI do more is
  // skipped and named while the rest of the part's change applies; one that widens who reads (it says why: call notes'
  // calls and makeSpaces, the deal's stage, each moment) applies there as on screen (product owner), since
  // whoever applies a setup is a manager acting as themselves. Turning any off (or lowering it) applies.
  it.each([
    { capability: "garden", option: "aiFixes", low: false, high: true, rest: { hour: 9 } },
    { capability: "garden", option: "openMax", low: 5, high: 20, rest: { hour: 9 } },
    { capability: "garden", option: "suggest", low: false, high: true, rest: { hour: 9 } },
    { capability: "followup", option: "onQuestion", low: false, high: true, rest: { quietHours: 6 } },
    { capability: "followup", option: "onFinished", low: false, high: true, rest: { quietHours: 6 } },
    // H3: not what AI may do but who reads a call's notes, a person's choice all the same.
    { capability: "listen", option: "calls", low: "shared", high: "matched", rest: { folder: "Call notes" } },
    // H3b: a space for a company with none lets the brain make spaces, each read as its type's new spaces are.
    { capability: "listen", option: "makeSpaces", low: false, high: true, rest: { folder: "Call notes" } },
    // H6: each trigger of the overview pages starts runs that call the model and write.
    { capability: "page", option: "onCall", low: false, high: true, rest: { onSent: false } },
    { capability: "page", option: "onSent", low: false, high: true, rest: { daily: false } },
    { capability: "page", option: "daily", low: false, high: true, rest: { onCall: false } },
    // H6, review 7: not what AI may do but who reads a deal's stage, a person's choice all the same.
    { capability: "page", option: "showStage", low: false, high: true, rest: { daily: false } },
    // H11: a moment switched on acts on another product's events; the signed copies one files are read by a whole space.
    { capability: "moments", option: "corsac-signed", low: false, high: true, rest: { "fennec-stage": false } },
    { capability: "moments", option: "fennec-stage", low: false, high: true, rest: { "corsac-signed": false } },
    // H14: phone call notes filed in a client's space are read by everyone who reads that space.
    { capability: "moments", option: "cape-calls", low: false, high: true, rest: { "fennec-stage": false } },
  ] as const)("over MCP, widening $option ($capability) is skipped unless it is who reads, and the rest applies; narrowing it applies", async ({ capability, option, low, high, rest }) => {
    // The options that widen who reads say why (AI_WIDENING_OPTIONS): the six the ruling covers.
    const reads = typeof (AI_WIDENING_OPTIONS[capability]!.widens as Record<string, unknown>)[option] === "object";
    expect(reads).toBe(["calls", "makeSpaces", "showStage", "corsac-signed", "fennec-stage", "cape-calls"].includes(option));
    expect(Object.keys(AI_WIDENING_OPTIONS[capability]!.widens)).toContain(option);
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    await setOrgBrain(db(), admin, capability, { options: { [option]: low } });
    const base = await fileOf(admin);
    const withOptions = (options: Record<string, unknown>): Setup => ({ ...base, brain: { parts: { [capability]: { options } }, spaces: {} } });
    const viaMcp = async (file: Setup) => {
      const r = await call(ctxOf({ ...admin, role: "admin" }), "apply_configuration", { configuration: file, dry_run: false, idempotency_key: key() });
      return (r.data.changes as Array<{ part: string; key: string; kind: string; detail?: string }>).filter((c) => c.part === "brain");
    };

    const wider = await viaMcp(withOptions({ [option]: high, ...rest }));
    if (reads) {
      expect(wider).toEqual([{ part: "brain", key: capability, kind: "changed", detail: expect.any(String) }]);
      expect(wider[0]!.detail!.split(", ").sort()).toEqual([...Object.keys(rest), option].sort());
      expect((await orgSwitches(db(), org.id))[capability].options).toEqual({ [option]: high, ...rest });
    } else {
      expect(wider).toEqual([
        { part: "brain", key: capability, kind: "skipped", detail: expect.stringContaining(`Setting ${option} of`) },
        { part: "brain", key: capability, kind: "changed", detail: Object.keys(rest).join(", ") },
      ]);
      expect(wider[0]!.detail).toContain("never over MCP");
      expect((await orgSwitches(db(), org.id))[capability].options).toEqual({ [option]: low, ...rest });
    }

    // A person takes it on screen; then narrowing it back over MCP applies.
    await applySetup(db(), admin, withOptions({ [option]: high }), { dryRun: false, by: "screen" });
    expect((await orgSwitches(db(), org.id))[capability].options[option]).toBe(high);
    expect(await viaMcp(withOptions({ [option]: low }))).toEqual([{ part: "brain", key: capability, kind: "changed", detail: option }]);
    expect((await orgSwitches(db(), org.id))[capability].options[option]).toBe(low);
  });

  it("carries Phone calls filed (H14): exported, applied by a person, marked on from then, and compared alike", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    await setOrgBrain(db(), admin, "moments", { on: true, options: { "cape-calls": true } });
    const file = await fileOf(admin);
    expect(file.brain?.parts.moments).toMatchObject({ options: { "cape-calls": true } });
    const other = await seedOrg();
    const otherAdmin = await seedPerson(other, { role: "admin" });
    expect((await unlike(org, other)).filter((l) => l.startsWith("brain"))).not.toEqual([]);
    await applySetup(db(), otherAdmin, file, { dryRun: false, by: "screen" });
    expect((await orgSwitches(db(), other.id)).moments.options).toMatchObject({ "cape-calls": true });
    // Switched on through the file, it is on from now: a call that ended before is never filed.
    const [mark] = await db().select().from(brainMomentOn).where(and(eq(brainMomentOn.organisationId, other.id), eq(brainMomentOn.moment, "cape-calls")));
    expect(mark?.onSince).toBeInstanceOf(Date);
    expect((await unlike(org, other)).filter((l) => l.startsWith("brain"))).toEqual([]);
  });

  it("carries the deal-stage moment (H12): exported as a person switched it, applied on screen and by a manager over MCP alike", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    await setOrgBrain(db(), admin, "moments", { on: true, options: { "fennec-stage": true } });
    const file = await fileOf(admin);
    expect(file.brain?.parts.moments).toEqual({ on: true, options: { "fennec-stage": true } });

    const other = await seedOrg();
    const otherAdmin = await seedPerson(other, { role: "admin" });
    await applySetup(db(), otherAdmin, file, { dryRun: false, by: "screen" });
    expect((await orgSwitches(db(), other.id)).moments).toMatchObject({ on: true, options: { "fennec-stage": true } });
    expect((await unlike(org, other)).filter((l) => l.startsWith("brain"))).toEqual([]);
    expect((await fileOf(otherAdmin)).brain).toEqual(file.brain);

    const third = await seedOrg();
    const thirdAdmin = await seedPerson(third, { role: "admin" });
    const r = await call(ctxOf({ ...thirdAdmin, role: "admin" }), "apply_configuration", { configuration: file, dry_run: false, idempotency_key: key() });
    expect((r.data.changes as Array<{ part: string; key: string; kind: string }>).filter((c) => c.part === "brain" && c.kind === "skipped")).toEqual([]);
    expect((await orgSwitches(db(), third.id)).moments.options["fennec-stage"]).toBe(true);
  });

  it("over MCP, applies every schedule, folder and lead time, whichever way it moves", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const parts = {
      listen: { options: { folder: "Call notes", waitingDays: 30 } },
      followup: { options: { quietHours: 2 } },
      brief: { options: { folder: "Before the call", leadMinutes: 15 } },
      garden: { options: { cadence: "daily", weekday: 3, hour: 5 } },
    };
    const r = await call(ctxOf({ ...admin, role: "admin" }), "apply_configuration", { configuration: { ...(await fileOf(admin)), brain: { parts, spaces: {} } }, dry_run: false, idempotency_key: key() });
    const brain = (r.data.changes as Array<{ part: string; kind: string }>).filter((c) => c.part === "brain");
    expect(brain.map((c) => c.kind)).toEqual(["changed", "changed", "changed", "changed"]);
    const now = await orgSwitches(db(), org.id);
    for (const [capability, part] of Object.entries(parts)) expect(now[capability as keyof typeof parts].options).toEqual(part.options);
  });

  it("leaves the brain as it is for a file written before it, and refuses a part or an option it cannot take", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    // A fresh install where nobody set anything has nothing to say.
    expect((await fileOf(admin)).brain).toBeNull();
    await setOrgBrain(db(), admin, "garden", { on: false, cap: 4, options: { cadence: "daily" } });
    const before = await orgSwitches(db(), org.id);
    const { brain: _brain, ...older } = await fileOf(admin);
    expect((await applySetup(db(), admin, older, { dryRun: false, by: "screen" })).changes).toEqual([]);
    expect(await orgSwitches(db(), org.id)).toEqual(before);

    const refusal = (input: unknown) => applySetup(db(), admin, input, { dryRun: false, by: "screen" }).then(() => "not refused", (e: Error) => (e instanceof SetupRefusal ? e.message : `not a refusal: ${e.message}`));
    expect(await refusal({ ...older, brain: { parts: { dream: { on: true } } } })).toMatch(/brain\.parts\.dream/);
    expect(await refusal({ ...older, brain: { parts: { brief: { cap: 501 } } } })).toMatch(/brain\.parts\.brief\.cap/);
    expect(await refusal({ ...older, brain: { parts: { brief: { options: { leadMinutes: 5 } } } } })).toMatch(/brain\.parts\.brief\.options: leadMinutes is a whole number of minutes/);
    expect(await refusal({ ...older, brain: { parts: {}, identity: "usr_x" } })).toMatch(/identity is not part of version 1/);
    // A space is named by its slug in a file, never by an id that means nothing on another install (H3).
    expect(await refusal({ ...older, brain: { parts: { listen: { options: { unmatchedSpaceId: "spc_abcdefgh" } } } } })).toMatch(/by its slug \(unmatchedSpace\)/);
    expect(await refusal({ ...older, brain: { parts: { listen: { options: { unmatchedSpace: "Not a slug" } } } } })).toMatch(/unmatchedSpace is a space's slug/);
    expect(await orgSwitches(db(), org.id)).toEqual(before);
  });

  it("carries the space for calls with no company by its slug, rebuilds it on another install, and keeps the rest when that install lacks it (H3)", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const company = await createSpace(db(), admin, { name: "Company", type: "team", visibility: "org" });
    await setOrgBrain(db(), admin, "listen", { options: { folder: "Call notes", unmatchedSpaceId: company.id } });
    // What Arctic last confirmed is Arctic's state, never configuration.
    await db().insert(brainOrgSettings).values({ organisationId: org.id, arcticCalls: "matched", arcticCallsAt: new Date() });
    const file = await fileOf(admin);
    expect(file.brain?.parts.listen?.options).toEqual({ folder: "Call notes", unmatchedSpace: company.slug });
    expect(JSON.stringify(file)).not.toContain(company.id);
    expect(JSON.stringify(file)).not.toMatch(/arctic_?[Cc]alls/);

    const other = await seedOrg();
    const otherAdmin = await seedPerson(other, { role: "admin" });
    const applied = await applySetup(db(), otherAdmin, file, { dryRun: false, by: "screen" });
    expect(applied.changes.filter((c) => c.part === "brain")).toEqual([{ part: "brain", key: "listen", kind: "changed", detail: "folder, unmatchedSpaceId" }]);
    const [here] = await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, other.id), eq(spaces.slug, company.slug)));
    expect((await orgSwitches(db(), other.id)).listen.options).toEqual({ folder: "Call notes", unmatchedSpaceId: here!.id });
    expect((await unlike(org, other)).filter((l) => l.startsWith("brain"))).toEqual([]);

    // An install with no such space keeps its own for that one option, says so, and takes the rest.
    const third = await seedOrg();
    const thirdAdmin = await seedPerson(third, { role: "admin" });
    const lacking: Setup = { ...(await fileOf(thirdAdmin)), brain: { parts: { listen: { options: { folder: "Notes of calls", unmatchedSpace: "nowhere-here" } } }, spaces: {} } };
    const kept = (await applySetup(db(), thirdAdmin, lacking, { dryRun: false, by: "screen" })).changes.filter((c) => c.part === "brain");
    expect(kept).toEqual([
      { part: "brain", key: "listen/unmatchedSpace", kind: "kept", detail: expect.stringContaining("no shared space nowhere-here here") },
      { part: "brain", key: "listen", kind: "changed", detail: "folder" },
    ]);
    expect((await orgSwitches(db(), third.id)).listen.options).toEqual({ folder: "Notes of calls" });
  });

  it("carries a space for a company with none, and an install where a new one would shut the brain out keeps its own, saying why (H3b)", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    await setOrgBrain(db(), admin, "listen", { options: { folder: "Call notes", makeSpaces: true } });
    const file = await fileOf(admin);
    expect(file.brain?.parts.listen?.options).toEqual({ folder: "Call notes", makeSpaces: true });

    const other = await seedOrg();
    const otherAdmin = await seedPerson(other, { role: "admin" });
    const applied = await applySetup(db(), otherAdmin, file, { dryRun: false, by: "screen" });
    expect(applied.changes.filter((c) => c.part === "brain")).toEqual([{ part: "brain", key: "listen", kind: "changed", detail: "folder, makeSpaces" }]);
    expect((await orgSwitches(db(), other.id)).listen.options).toEqual({ folder: "Call notes", makeSpaces: true });
    expect((await unlike(org, other)).filter((l) => l.startsWith("brain"))).toEqual([]);

    // Where a new client space starts for admins only, the brain's agent could not open one: kept, with why.
    const third = await seedOrg();
    const thirdAdmin = await seedPerson(third, { role: "admin" });
    const agent = await seedPerson(third, { kind: "agent", name: "Brain" });
    await setBrainIdentity(db(), thirdAdmin, agent.id);
    await db().update(spaceTypes).set({ defaultVisibility: "admins" }).where(and(eq(spaceTypes.organisationId, third.id), eq(spaceTypes.key, "clients")));
    const kept = (await applySetup(db(), thirdAdmin, { ...(await fileOf(thirdAdmin)), brain: file.brain }, { dryRun: false, by: "screen" })).changes.filter((c) => c.part === "brain");
    expect(kept).toEqual([
      { part: "brain", key: "listen/makeSpaces", kind: "kept", detail: expect.stringContaining("only some people can open it") },
      { part: "brain", key: "listen", kind: "changed", detail: "folder" },
    ]);
    expect((await orgSwitches(db(), third.id)).listen.options).toEqual({ folder: "Call notes" });
  });

  it("keeps its own space for calls with no company where the brain's agent here cannot file in the file's, says why, and takes the rest (H3 review)", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const company = await createSpace(db(), admin, { name: "Company", type: "team", visibility: "org" });
    // Here the brain acts as an agent no member of Company, whose type lets AI only suggest and whose editors alone suggest.
    const agent = await seedPerson(org, { kind: "agent", name: "Brain" });
    await setBrainIdentity(db(), admin, agent.id);
    const [team] = await db().select({ typeId: spaces.typeId }).from(spaces).where(eq(spaces.id, company.id));
    await db().update(spaceTypes).set({ agents: "suggest" }).where(eq(spaceTypes.id, team!.typeId!));
    await setSpaceCollaboration(db(), admin, company.id, { suggestionsFrom: "editors" });

    const file: Setup = { ...(await fileOf(admin)), brain: { parts: { listen: { options: { folder: "Notes of calls", unmatchedSpace: company.slug } } }, spaces: {} } };
    const changes = (await applySetup(db(), admin, file, { dryRun: false, by: "screen" })).changes.filter((c) => c.part === "brain");
    expect(changes).toEqual([
      {
        part: "brain",
        key: "listen/unmatchedSpace",
        kind: "kept",
        detail:
          "The brain's agent can read Company but may neither write nor suggest there. A manager of Company adds the brain's agent as a member who can edit (the space's settings, Members), or lets readers suggest there. Until then calls with no company keep going where they go now. The rest of call notes applies.",
      },
      { part: "brain", key: "listen", kind: "changed", detail: "folder" },
    ]);
    expect((await orgSwitches(db(), org.id)).listen.options).toEqual({ folder: "Notes of calls" });
  });
});

describe("the setup file and a space type's instructions for agents (0077)", () => {
  it("carries them by their template's space and key, applies them to another install with the template, and leaves them where a file has none", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    // The one step of Settings, Templates: the starters, and every type following Instructions for agents.
    await addStarterTemplates(db(), admin);
    const file = await fileOf(admin);
    const howTo = file.templates.find((t) => t.page.title === "Instructions for agents")!;
    expect(howTo.page.key).toBe("instructions");
    expect(file.spaceTypes.map((t) => t.instructions)).toEqual(file.spaceTypes.map(() => ({ space: howTo.space, key: "instructions", title: "Instructions for agents" })));

    const other = await seedOrg();
    const otherAdmin = await seedPerson(other, { role: "admin" });
    // The compare reads each type's instructions from its tables: until the file is applied, they differ.
    expect((await unlike(org, other)).filter((l) => l.includes(".instructions:"))).toEqual(file.spaceTypes.map((t) => `spaceTypes  ${t.key}.instructions: a "${howTo.space}/instructions", b null`).sort());
    const applied = await applySetup(db(), otherAdmin, file, { dryRun: false, by: "mcp" });
    expect(applied.changes).toContainEqual({ part: "spaceTypes", key: "clients", kind: "changed", detail: "instructions" });
    // It lets AI do nothing more, so it is not skipped over MCP.
    expect(applied.changes.filter((c) => c.kind === "skipped")).toEqual([]);
    const [copy] = await db().select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, other.id), eq(pages.key, "instructions"), eq(pages.templateScope, "organisation"), isNull(pages.trashedAt)));
    expect((await listSpaceTypes(db(), other.id)).map((t) => t.instructionsTemplateId)).toEqual([copy!.id, copy!.id]);
    expect(await fileOf(otherAdmin)).toEqual(file);
    expect(await unlike(org, other)).toEqual([]);
    expect((await applySetup(db(), otherAdmin, file, { dryRun: false, by: "screen" })).changes).toEqual([]);

    // A file written before 0077 has no instructions: it reads, and leaves the install's own as they are.
    const before = { ...file, spaceTypes: file.spaceTypes.map(({ instructions: _i, ...t }) => t) };
    expect((await applySetup(db(), otherAdmin, before, { dryRun: false, by: "screen" })).changes).toEqual([]);
    expect((await listSpaceTypes(db(), other.id)).map((t) => t.instructionsTemplateId)).toEqual([copy!.id, copy!.id]);
  });
});

describe("the setup file and what a space type's writes do with the pages they name (0079)", () => {
  it("carries link_mentions as set, leaves an unset one unset, and over MCP a manager raises one to on as on screen", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    await defineSpaceType(db(), admin, { key: "clients", linkMentions: "on" });
    await defineSpaceType(db(), admin, { key: "team", linkMentions: "off" });
    const file = await fileOf(admin);
    expect(Object.fromEntries(file.spaceTypes.map((t) => [t.key, t.linkMentions]))).toEqual({ team: "off", clients: "on" });

    // A fresh install's types are unset, which reads as suggest and is exported as unset, never as today's default.
    const other = await seedOrg();
    const otherAdmin = await seedPerson(other, { role: "admin" });
    expect((await fileOf(otherAdmin)).spaceTypes.map((t) => t.linkMentions)).toEqual([null, null]);
    expect((await unlike(org, other)).filter((l) => l.includes(".link_mentions:")).sort()).toEqual([
      'spaceTypes  clients.link_mentions: a "on", b "suggest"',
      'spaceTypes  team.link_mentions: a "off", b "suggest"',
    ]);

    // Over MCP a manager applies it as on screen, and the two installs compare alike.
    await applySetup(db(), { ...otherAdmin, kind: "person" }, file, { dryRun: false, by: "mcp" });
    expect((await listSpaceTypes(db(), other.id)).map((t) => [t.key, t.linkMentions]).sort()).toEqual([["clients", "on"], ["team", "off"]]);
    expect((await unlike(org, other)).filter((l) => l.includes("link_mentions"))).toEqual([]);

    // A file written before 0079 has none: it reads, and leaves the install's own as they are.
    const before = { ...file, spaceTypes: file.spaceTypes.map(({ linkMentions: _l, ...t }) => t) };
    expect((await applySetup(db(), otherAdmin, before, { dryRun: false, by: "screen" })).changes.filter((c) => c.detail?.includes("linkMentions"))).toEqual([]);
    expect((await listSpaceTypes(db(), other.id)).map((t) => [t.key, t.linkMentions]).sort()).toEqual([["clients", "on"], ["team", "off"]]);
  });
});

describe("a setup file that names a deleted space", () => {
  it("makes no second space under its slug: it says the space was deleted and can be restored, and applies once it is", async () => {
    const { deleteSpace, restoreDeletedSpace } = await import("@/lib/spaces/lifecycle");
    const { seedSpace } = await import("@/lib/test/shell-factories");
    const { spaces } = await import("@/lib/db/schema");
    const { eq } = await import("drizzle-orm");
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const space = await seedSpace(org, { visibility: "org", name: "Handbook", members: [[admin.id, "manage"]] });
    const file = await fileOf(admin);
    expect(file.spaces.map((x) => x.slug)).toContain(space.slug);
    await deleteSpace(db(), admin, space.id);

    const applied = await applySetup(db(), admin, file, { dryRun: false, by: "screen" });
    const said = applied.changes.filter((c) => c.kind === "kept" && c.key === space.slug);
    expect(said.map((c) => c.detail).join(" ")).toMatch(/A deleted space has that slug\. Restore it from Deleted spaces/);
    const rows = await db().select({ id: spaces.id, deletedAt: spaces.deletedAt }).from(spaces).where(eq(spaces.organisationId, org.id));
    expect(rows.filter((r) => r.id !== space.id && !r.deletedAt).length).toBe(rows.length - 1);
    expect(rows.find((r) => r.id === space.id)!.deletedAt).not.toBeNull();
    expect((await db().select().from(spaces).where(eq(spaces.slug, space.slug))).length).toBe(1);

    await restoreDeletedSpace(db(), admin, space.id);
    const again = await applySetup(db(), admin, file, { dryRun: false, by: "screen" });
    expect(again.changes.filter((c) => c.kind === "kept")).toEqual([]);
  });
});

describe("a setup file whose slug cannot be used here", () => {
  it("makes the space at a tailed address in the same words whatever holds the slug, in a preview too, and finds it again by its name", async () => {
    const { deleteSpace } = await import("@/lib/spaces/lifecycle");
    const { changeSpaceSlug } = await import("@/lib/spaces/write");
    const { seedSpace } = await import("@/lib/test/shell-factories");
    const { spaces, spaceMembers } = await import("@/lib/db/schema");
    const { and, eq } = await import("drizzle-orm");
    const { OTHER_ADDRESS } = await import("./apply");
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const keeper = await seedPerson(org, { name: "Kit Keeper" });
    // Three slugs the manager applying the file cannot use and cannot see why: a private space they are not in, a
    // private space that was deleted (which they may not restore), and an address a private space had before.
    const hidden = await seedSpace(org, { visibility: "private", name: "Board", members: [[keeper.id, "manage"]] });
    const gone = await seedSpace(org, { visibility: "private", name: "Gone", members: [[keeper.id, "manage"]] });
    await deleteSpace(db(), keeper, gone.id);
    const moved = await seedSpace(org, { visibility: "private", name: "Moved", members: [[keeper.id, "manage"]] });
    await changeSpaceSlug(db(), keeper, moved.id, "elsewhere");
    const free = "quite-free";
    // A space the file already describes, for the shape of a space's settings.
    await seedSpace(org, { visibility: "org", name: "Model", members: [[admin.id, "manage"]] });
    const base = (await fileOf(admin)) as { spaces: Array<Record<string, unknown>> } & Record<string, unknown>;
    const shape = { type: "team", kind: "shared", visibility: "org" };
    const file = {
      ...base,
      spaces: [
        ...base.spaces,
        ...[hidden.slug, gone.slug, moved.slug, free].map((slug, i) => ({ ...base.spaces[0]!, ...shape, slug, name: `Made ${i}`, linkedRecord: null, mirror: null, suiteApp: null })),
      ],
    };
    const saidOf = (r: Awaited<ReturnType<typeof applySetup>>, slug: string) => r.changes.filter((c) => c.part === "spaces" && c.key === slug && (c.kind === "added" || c.kind === "kept")).map((c) => [c.kind, c.detail]);

    // The preview and the apply read alike, and each of the three is answered in the same words.
    const preview = await applySetup(db(), admin, file, { dryRun: true, by: "screen" });
    const applied = await applySetup(db(), admin, file, { dryRun: false, by: "screen" });
    for (const r of [preview, applied]) {
      for (const slug of [hidden.slug, gone.slug, moved.slug]) expect(saidOf(r, slug)).toEqual([["added", OTHER_ADDRESS]]);
      expect(saidOf(r, free)).toEqual([["added", undefined]]);
    }
    expect(JSON.stringify(applied)).not.toMatch(/taken|deleted space/i);

    const mine = await db().select({ slug: spaces.slug, name: spaces.name }).from(spaces).innerJoin(spaceMembers, eq(spaceMembers.spaceId, spaces.id)).where(and(eq(spaces.organisationId, org.id), eq(spaceMembers.userId, admin.id)));
    const slugOf = (name: string) => mine.find((s) => s.name === name)!.slug;
    expect(slugOf("Made 0")).toMatch(new RegExp(`^${hidden.slug}-[a-z0-9]{4}$`));
    expect(slugOf("Made 1")).toMatch(new RegExp(`^${gone.slug}-[a-z0-9]{4}$`));
    expect(slugOf("Made 2")).toMatch(new RegExp(`^${moved.slug}-[a-z0-9]{4}$`));
    expect(slugOf("Made 3")).toBe(free);
    // The spaces that held them are untouched.
    expect((await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.slug, hidden.slug))))[0]!.id).toBe(hidden.id);

    // Applied again, each is found by its name: no second space, and it says where the first one is.
    const count = async () => (await db().select({ id: spaces.id }).from(spaces).where(eq(spaces.organisationId, org.id))).length;
    const before = await count();
    const again = await applySetup(db(), admin, file, { dryRun: false, by: "screen" });
    expect(await count()).toBe(before);
    expect(again.changes.filter((c) => c.part === "spaces" && c.kind === "added")).toEqual([]);
    expect(again.warnings.join(" ")).toContain(`Made 0 (${hidden.slug} in the file) is here as ${slugOf("Made 0")}, found by its name.`);
  });
});
