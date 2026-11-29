/**
 * Reading an install's configuration as a setup file (lib/setup/format.ts), for Settings, Organisation's "Download
 * this setup", `export_configuration` and `scripts/setup.ts export`. An admin's read, under their own access: a space
 * they cannot open is not in it, and nothing says it is missing (§7.5).
 *
 * What a file says is what someone here chose: a part an admin has never set (Ask, the notification defaults, a room
 * preset, the brand) is left out, so applying the file leaves the other install's own default standing. What cannot
 * travel is listed in `leftOut` beside the file, never in it.
 */
import { prefixForApp } from "@codefox/shared/contracts/suite-graph.ts";
import { and, asc, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { askSettings, BRAIN_CAPABILITIES, brainSettings, brainSpaceSettings, brands, fennecSettings, mirrors, noticeDefaultChoices, noticeDefaults, organisations, pages, roomPresets, roomSources, searchSettings, spaceLogos, spaces, spaceTypes, suiteSettings, users, versions } from "@/lib/db/schema";
import { readableSpace, type Viewer } from "@/lib/spaces/access";
import { listSpaceTypes } from "@/lib/spaces/types";
import { hybridOn } from "@/lib/search/hybrid-settings";
import { TOPICS, type Topic } from "@/lib/notifications/topics";
import { SETUP_FORMAT, SETUP_VERSION, type Setup, type SetupBrain, type SetupSpace, type SetupTemplate, type TemplatePage } from "./format";

export interface SetupExport {
  setup: Setup;
  /** What the file could not carry, in words: a file or artifact inside a template, a template holding what looks like a credential, a space's uploaded logo. */
  leftOut: string[];
}

/** The page a setup names by its space and its key, else its title. */
const pageRef = (p: { slug: string; key: string | null; title: string }) => ({ space: p.slug, key: p.key, title: p.title });

export async function exportSetup(db: DbOrTx, viewer: Viewer, now = new Date()): Promise<SetupExport> {
  const org = viewer.organisationId;
  const leftOut: string[] = [];

  const rows = await db
    .select({ space: spaces, type: spaceTypes.key, mirror: { repository: mirrors.repository, branch: mirrors.branch, paths: mirrors.paths }, roomsMayShow: roomSources.spaceId })
    .from(spaces)
    .innerJoin(spaceTypes, eq(spaceTypes.id, spaces.typeId))
    .leftJoin(mirrors, eq(mirrors.spaceId, spaces.id))
    .leftJoin(roomSources, and(eq(roomSources.organisationId, spaces.organisationId), eq(roomSources.spaceId, spaces.id)))
    .where(and(eq(spaces.organisationId, org), inArray(spaces.kind, ["shared", "mirrored"]), readableSpace(viewer)))
    .orderBy(asc(spaces.slug));
  const spacesOut: SetupSpace[] = rows.map(({ space: s, type, mirror, roomsMayShow }) => ({
    slug: s.slug,
    name: s.name,
    kind: s.kind as "shared" | "mirrored",
    type,
    visibility: s.visibility,
    linkedRecord: s.linkedRecordId,
    icon: s.icon,
    emoji: s.emoji,
    hue: s.hue,
    graphColour: s.graphColour,
    uploadQuotaMb: s.uploadQuotaMb,
    allowOutsideSharing: s.allowOutsideSharing,
    commentsFrom: s.commentsFrom,
    suggestionsFrom: s.suggestionsFrom,
    reviewAsks: s.reviewAsks,
    offerOrganisationTemplates: s.offerOrganisationTemplates,
    askReads: s.askReads,
    aiWritesDirectly: s.aiWritesDirectly,
    roomsMayShow: roomsMayShow !== null,
    suiteApp: s.suiteApp as SetupSpace["suiteApp"],
    mirror: mirror?.repository ? { repository: mirror.repository, branch: mirror.branch!, paths: [...mirror.paths!] } : null,
    // 0052: as its managers set it; unset stays null, never the "on" it reads as.
    hybridSearch: s.hybridSearch,
  }));
  const slugOf = new Map(rows.map((r) => [r.space.id, r.space.slug]));
  const logos = rows.length
    ? await db.select({ spaceId: spaceLogos.spaceId }).from(spaceLogos).where(and(eq(spaceLogos.organisationId, org), eq(spaceLogos.source, "upload"), inArray(spaceLogos.spaceId, [...slugOf.keys()])))
    : [];
  for (const l of logos) leftOut.push(`The logo uploaded to ${slugOf.get(l.spaceId)}: a space's own logo is set on its settings.`);

  // Release 5 (0062): a type's starting template, named as a template is (its space, then its key or title), and its
  // staleness as set. A template in a space the admin cannot open is left out of the file (the key, never null, so
  // applying it leaves the install's own), and said; one gone is none.
  const raw = new Map(
    (
      await db
        .select({ key: spaceTypes.key, stale: spaceTypes.staleAfterDays, starting: spaceTypes.startingTemplateId, instructions: spaceTypes.instructionsTemplateId, linkMentions: spaceTypes.linkMentions })
        .from(spaceTypes)
        .where(eq(spaceTypes.organisationId, org))
    ).map((r) => [r.key, r]),
  );
  // 0077: a type's instructions for agents are named the same way, from the same pages.
  const startingIds = [...raw.values()].flatMap((r) => [r.starting, r.instructions].filter((id): id is string => !!id));
  const startingPages = new Map(
    (startingIds.length
      ? await db.select({ id: pages.id, spaceId: pages.spaceId, key: pages.key, title: pages.title }).from(pages).where(and(inArray(pages.id, startingIds), eq(pages.templateScope, "organisation"), isNull(pages.trashedAt)))
      : []
    ).map((p) => [p.id, p]),
  );
  const startingOf = (t: { key: string; plural: string }, which: "starting" | "instructions" = "starting") => {
    const id = raw.get(t.key)?.[which];
    const p = id ? startingPages.get(id) : undefined;
    if (!p) return null;
    const slug = slugOf.get(p.spaceId);
    if (!slug) {
      leftOut.push(`The ${which === "starting" ? "starting template" : "instructions for agents"} of ${t.plural}, which is in a space you cannot open: choose it again on Settings, Space types.`);
      return undefined;
    }
    return pageRef({ slug, key: p.key, title: p.title });
  };
  const spaceTypesOut: Setup["spaceTypes"] = (await listSpaceTypes(db, org)).map((t) => ({
    key: t.key,
    singular: t.singular,
    plural: t.plural,
    position: t.position,
    railCap: t.railCap,
    goLetters: t.goLetters,
    look: t.look,
    icon: t.icon,
    emoji: t.emoji,
    link: t.link ? `${t.link.app}:${t.link.recordType}` : null,
    holdsRooms: t.holdsRooms,
    outsideSharing: t.outsideSharing,
    forOneParty: t.forOneParty,
    defaultVisibility: t.defaultVisibility,
    graphSlot: t.graphSlot,
    columns: t.columns,
    legacyKind: t.legacyKind,
    agents: t.agents,
    startingTemplate: startingOf(t),
    // The column as it is: unset stays null, never the 180 it reads as.
    staleAfterDays: raw.get(t.key)?.stale ?? null,
    instructions: startingOf(t, "instructions"),
    // 0079: as set; unset stays null, never the "suggest" it reads as.
    linkMentions: raw.get(t.key)?.linkMentions ?? null,
  }));

  const templates = await exportTemplates(db, org, slugOf, leftOut);

  const presetRows = await db
    .select({ preset: roomPresets, terms: { spaceId: pages.spaceId, key: pages.key, title: pages.title, trashedAt: pages.trashedAt } })
    .from(roomPresets)
    .leftJoin(pages, eq(pages.id, roomPresets.termsPageId))
    .where(eq(roomPresets.organisationId, org))
    .orderBy(asc(roomPresets.kind));
  const roomPresetsOut: Setup["roomPresets"] = presetRows.map(({ preset: p, terms }) => {
    // Named by its space and its key or title, and only where the reader can open it.
    const slug = terms?.spaceId && !terms.trashedAt ? slugOf.get(terms.spaceId) : undefined;
    if (p.termsPageId && !slug) leftOut.push(`The NDA of the room type ${p.name}, which is not a page you can open in a shared space.`);
    return {
      kind: p.kind,
      name: p.name,
      description: p.description,
      verifyEveryVisit: p.verifyEveryVisit,
      downloads: p.downloads,
      watermark: p.watermark,
      print: p.print,
      expiryDays: p.expiryDays,
      retentionDays: p.retentionDays,
      terms: slug && terms?.title ? pageRef({ slug, key: terms.key, title: terms.title }) : null,
      hidden: p.hiddenAt !== null,
      usual: p.isDefault === true,
    };
  });

  const [brand] = await db.select().from(brands).where(eq(brands.organisationId, org));
  const [ask] = await db.select({ on: askSettings.askOn }).from(askSettings).where(eq(askSettings.organisationId, org));
  const [search] = await db.select({ hybrid: searchSettings.hybridOn }).from(searchSettings).where(eq(searchSettings.organisationId, org));
  const [notice] = await db.select().from(noticeDefaults).where(eq(noticeDefaults.organisationId, org));
  const choices = await db.select().from(noticeDefaultChoices).where(eq(noticeDefaultChoices.organisationId, org)).orderBy(asc(noticeDefaultChoices.topic));
  const topics = choices.filter((c) => (TOPICS as readonly string[]).includes(c.topic));
  const links = await db.select({ app: suiteSettings.app, on: suiteSettings.linksOn }).from(suiteSettings).where(eq(suiteSettings.organisationId, org)).orderBy(asc(suiteSettings.app));
  const [fennec] = await db
    .select({ email: users.email })
    .from(fennecSettings)
    .innerJoin(users, and(eq(users.organisationId, fennecSettings.organisationId), eq(users.id, fennecSettings.defaultManagerId)))
    .where(eq(fennecSettings.organisationId, org));

  const setup: Setup = {
    format: SETUP_FORMAT,
    version: SETUP_VERSION,
    exportedAt: now.toISOString(),
    spaceTypes: spaceTypesOut,
    spaces: spacesOut,
    templates,
    roomPresets: roomPresetsOut,
    brand: brand
      ? { name: brand.name, accent: brand.accent, paper: brand.paper, logo: brand.logo && brand.logoType ? { type: brand.logoType, base64: Buffer.from(brand.logo).toString("base64") } : null }
      : null,
    ask: ask ? { on: ask.on } : null,
    // An admin's switch where one was set; else nothing, where it does what a new install's does (on), and off for an
    // organisation from before 0052 (`HYBRID_DEFAULT`), so a file from there applied to a new install leaves it off.
    search: search ? { hybrid: search.hybrid } : (await hybridOn(db, org)) ? null : { hybrid: false },
    notices:
      notice?.digestHour != null || notice?.timeZone || topics.length || notice?.waitingEvery || notice?.waitingOverdueDays != null
        ? {
            digestHour: notice?.digestHour ?? null,
            timeZone: notice?.timeZone ?? null,
            topics: Object.fromEntries(topics.map((c) => [c.topic as Topic, { inbox: c.inbox, email: c.emailWhen }])),
            waitingEvery: notice?.waitingEvery ?? null,
            waitingOverdueDays: notice?.waitingOverdueDays ?? null,
          }
        : null,
    suiteLinks: Object.fromEntries(links.map((l) => [prefixForApp(l.app), l.on])),
    fennec: fennec ? { defaultManager: fennec.email } : null,
    brain: await exportBrain(db, org, slugOf, leftOut),
  };
  return { setup, leftOut };
}

/**
 * The brain (0064) as an admin chose it: each part they set (on or off, a cap only where they set one, the options
 * they saved), and each switch a space's managers set, for the spaces in the file. A part nobody set is left out where
 * it does what a fresh install's does (on); an organisation from before 0064 has it off, and says so, so a file from
 * there applied to a fresh install leaves it off. Never the agent it acts as, nor its runs.
 */
async function exportBrain(db: DbOrTx, org: string, slugOf: Map<string, string>, leftOut: string[]): Promise<Setup["brain"]> {
  const rows = await db.select().from(brainSettings).where(eq(brainSettings.organisationId, org));
  const [o] = await db.select({ onByDefault: organisations.brainOnByDefault }).from(organisations).where(eq(organisations.id, org));
  const parts: SetupBrain["parts"] = {};
  for (const capability of BRAIN_CAPABILITIES) {
    const row = rows.find((r) => r.capability === capability);
    if (row) {
      const options = capability === "listen" ? spaceBySlug(row.options, slugOf, leftOut) : row.options;
      // A row nobody saved (`updated_by` NULL) that is on only because the organisation's parts are (a fresh install's
      // call notes, which its first setup gave a space, H7) says nothing of `on`, as no row would: applied to an install
      // with the part off, it stays off. One a migration switched off (0081's overview pages) still says so.
      const followsDefault = row.updatedBy === null && row.enabled && o?.onByDefault === true;
      parts[capability] = { ...(followsDefault ? {} : { on: row.enabled }), ...(row.runCap !== null ? { cap: row.runCap } : {}), ...(Object.keys(options).length ? { options } : {}) };
      if (!Object.keys(parts[capability]!).length) delete parts[capability];
    } else if (o?.onByDefault !== true) parts[capability] = { on: false };
  }
  const choices = slugOf.size
    ? await db
        .select({ spaceId: brainSpaceSettings.spaceId, capability: brainSpaceSettings.capability, enabled: brainSpaceSettings.enabled })
        .from(brainSpaceSettings)
        .where(and(eq(brainSpaceSettings.organisationId, org), inArray(brainSpaceSettings.spaceId, [...slugOf.keys()])))
        .orderBy(asc(brainSpaceSettings.capability))
    : [];
  const spacesOut: SetupBrain["spaces"] = {};
  for (const [id, slug] of slugOf) {
    const mine = choices.filter((ch) => ch.spaceId === id);
    if (mine.length) spacesOut[slug] = Object.fromEntries(mine.map((ch) => [ch.capability, ch.enabled]));
  }
  return Object.keys(parts).length || Object.keys(spacesOut).length ? { parts, spaces: spacesOut } : null;
}

/**
 * Call notes' options with the space for calls with no company (H3) named by its slug (`unmatchedSpace`), as the file
 * names every space; a space the file does not carry is left out of it and said so. Arctic's last word on which calls
 * it sends (`brain_org_settings.arctic_calls`) is Arctic's state, never configuration, and is not read here.
 */
function spaceBySlug(raw: Record<string, unknown>, slugOf: Map<string, string>, leftOut: string[]): Record<string, unknown> {
  if (!("unmatchedSpaceId" in raw)) return raw;
  const { unmatchedSpaceId, ...rest } = raw;
  if (unmatchedSpaceId === null) return { ...rest, unmatchedSpace: null };
  const slug = typeof unmatchedSpaceId === "string" ? slugOf.get(unmatchedSpaceId) : undefined;
  if (slug) return { ...rest, unmatchedSpace: slug };
  leftOut.push("The space for calls with no company (Settings, Brain, call notes), which is not a shared space you can open: choose it again there.");
  return rest;
}

/**
 * Every live template in a space the reader can open (§7.2), with the pages inside it: each doc's latest text, each
 * folder as a folder. A file or an artifact is not carried, and a template whose text looks like it holds a
 * credential (§16.4) is left out whole: nothing secret goes in a setup.
 */
async function exportTemplates(db: DbOrTx, org: string, slugOf: Map<string, string>, leftOut: string[]): Promise<SetupTemplate[]> {
  const spaceIds = [...slugOf.keys()];
  if (!spaceIds.length) return [];
  const roots = await db
    .select({ id: pages.id, spaceId: pages.spaceId, title: pages.title, scope: pages.templateScope })
    .from(pages)
    .where(and(eq(pages.organisationId, org), inArray(pages.spaceId, spaceIds), isNotNull(pages.templateScope), isNull(pages.trashedAt)))
    .orderBy(asc(pages.title), asc(pages.id));
  const out: SetupTemplate[] = [];
  for (const root of roots) {
    const flagged: string[] = [];
    const page = await templatePage(db, org, root.id, `${slugOf.get(root.spaceId)}: ${root.title}`, leftOut, flagged);
    if (!page) continue;
    if (flagged.length) {
      leftOut.push(`The template ${root.title} in ${slugOf.get(root.spaceId)}: ${flagged.join(", ")} looks like it holds a credential, and nothing secret goes in a setup.`);
      continue;
    }
    out.push({ space: slugOf.get(root.spaceId)!, scope: root.scope!, active: true, page });
  }
  return out.sort((a, b) => `${a.space}/${a.page.title}`.localeCompare(`${b.space}/${b.page.title}`));
}

async function templatePage(db: DbOrTx, org: string, pageId: string, where: string, leftOut: string[], flagged: string[]): Promise<TemplatePage | null> {
  const [p] = await db.select({ title: pages.title, key: pages.key, kind: pages.kind, folder: pages.madeAsFolder }).from(pages).where(eq(pages.id, pageId));
  if (!p) return null;
  if (p.kind !== "doc") {
    leftOut.push(`${where}: ${p.title} is ${p.kind === "file" ? "a file" : "an artifact"}, which a setup does not carry.`);
    return null;
  }
  const [latest] = await db
    .select({ markdown: versions.markdown, flagged: versions.credentialFlagged })
    .from(versions)
    .where(and(eq(versions.organisationId, org), eq(versions.pageId, pageId)))
    .orderBy(desc(versions.number))
    .limit(1);
  if (latest?.flagged) flagged.push(p.title);
  const children = await db
    .select({ id: pages.id })
    .from(pages)
    .where(and(eq(pages.organisationId, org), eq(pages.parentId, pageId), isNull(pages.trashedAt)))
    .orderBy(asc(pages.sortKey));
  const inside: TemplatePage[] = [];
  for (const c of children) {
    const child = await templatePage(db, org, c.id, where, leftOut, flagged);
    if (child) inside.push(child);
  }
  return { title: p.title, key: p.key, folder: p.folder, markdown: latest?.markdown ?? "", pages: inside };
}
