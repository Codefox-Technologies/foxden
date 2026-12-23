/**
 * A fresh install is seeded; nothing here ever runs by itself for an organisation that exists. An admin's
 * `addStarterTemplates` adds only what is missing and changes nothing that is there. The link forms are
 * written in code, so no template holds a link to a page that does not exist.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { seedAutomaticDefaults } from "@/lib/brain/automatic";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { audit, pages, spaceMembers, spaces, spaceTypes } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { INSTRUCTIONS_KEY } from "@/lib/pages/instructions";
import { OVERVIEW_KEY } from "@/lib/brain/page/key";
import { insertPage } from "@/lib/pages/write";
import { changeBy } from "@/lib/changes/by";
import { canEditPages, listSpaces, type Viewer } from "@/lib/spaces/access";
import { defineSpaceType, listSpaceTypes, type SpaceType } from "@/lib/spaces/types";
import { slugify, uniqueSlug } from "@/lib/spaces/slug";
import { insertVersion } from "@/lib/write/versions";
import { organisationTemplates } from "./list";

export interface Starter {
  title: string;
  key: string | null;
  markdown: string;
}

const TIMELINE =
  "## Timeline\n\n- YYYY-MM-DD: What happened, in one line, linking each person, company, meeting and decision it names, and where it came from (`[[Source page]]`).\n";
const SOURCES = "## Sources\n\n- `[[Source page]]`: what it is, and when it was read. Every fact above names one of these; add each to `sources` above too.\n";

export const STARTER_TEMPLATES: readonly Starter[] = [
  {
    title: "Person",
    key: null,
    markdown:
      "---\ntype: person\naliases: []\nsources: []\nreviewed:\n---\n\n" +
      "Title this page with their name as people write it in a sentence (first and last name, no title or role), so every mention of them can link here. " +
      "Put each other name they go by (a nickname, a maiden name, initials) in `aliases`.\n\n" +
      "Who they are, in one paragraph: their role, the organisation they work for, how they work with us and what matters most about them now. " +
      "Rewrite this paragraph as the facts change, and give each fact a source.\n\n" +
      "## Facts\n\n- Role: their role, and since when (`[[Source page]]`).\n- Works at: `[[Company]]`.\n- Works with: `[[Person]]`, and how.\n\n" +
      `${TIMELINE}\n${SOURCES}`,
  },
  {
    title: "Company",
    key: null,
    markdown:
      "---\ntype: company\naliases: []\nsources: []\nreviewed:\n---\n\n" +
      "Title this page with the short name people write in a sentence, not the full legal name, so every mention of the company can link here. " +
      "Put its legal name, former names, abbreviations and brands in `aliases`.\n\n" +
      "What the company is, in one paragraph: what it does and where, how it relates to us (a client, a supplier, a partner) and where things stand now. " +
      "Keep it current, and give each fact a source.\n\n" +
      "## People\n\n- `[[Person]]`: their role there.\n\n" +
      "## Meetings and decisions\n\n- `[[Meeting]]` or `[[Decision]]`: what it was, in one line.\n\n" +
      `${TIMELINE}\n${SOURCES}`,
  },
  {
    title: "Project",
    key: null,
    markdown:
      "---\ntype: project\nstatus: active\nowner:\naliases: []\nsources: []\nreviewed:\n---\n\n" +
      "Title this page with the name people use for the project in a sentence; put its other names and codes in `aliases`.\n\n" +
      "What the project is for, in one paragraph: the outcome it should reach, for whom (`[[Company]]`) and by when, who leads it (`[[Person]]`), and how it stands now.\n\n" +
      "## Decisions\n\n- `[[Decision]]`: what was decided, in one line.\n\n" +
      `${TIMELINE}\n${SOURCES}`,
  },
  {
    title: "Meeting",
    key: null,
    markdown:
      "---\ntype: meeting\ndate:\nattendees: []\nsources: []\n---\n\n" +
      "Title this page with its date and what it was, in a few words. Who was there: `[[Person]]`, `[[Person]]`, from `[[Company]]`.\n\n" +
      "What the meeting was for and what came of it, in one paragraph.\n\n" +
      "## Decisions\n\n- What was decided, and by whom; each one worth keeping gets its own `[[Decision]]` page.\n\n" +
      "## Actions\n\n- Who does what, by when.\n\n" +
      "## Notes\n\n- Each point worth keeping, with where it came from (the call's notes or recording).\n\n" +
      SOURCES,
  },
  {
    title: "Decision",
    key: null,
    markdown:
      "---\ntype: decision\nstatus: decided\ndate:\ndecided-in:\nsupersedes:\naliases: []\nsources: []\n---\n\n" +
      "Title this page with what was decided, in the few words people would use for it in a sentence, so later pages can link to it. Put other ways of saying it in `aliases`.\n\n" +
      "What was decided, in one paragraph: the choice, who made it (`[[Person]]`) and in which meeting (`[[Meeting]]`), why, and what it changes. " +
      "When a later decision replaces it, the later one names it in its `supersedes` property.\n\n" +
      "## Options considered\n\n- Each option, and why it was or was not chosen.\n\n" +
      `${TIMELINE}\n${SOURCES}`,
  },
  {
    // H6: the page the brain keeps in each space for one outside party (lib/brain/page/render.ts reads its headings, in
    // order, and its opening lines; an organisation changes either here). The eighth, Delivery, the brain adds to
    // a page only once one of the space's deals is won in Fennec.
    title: "Overview",
    key: OVERVIEW_KEY,
    markdown:
      "---\ntype: overview\n---\n\n" +
      "Where things stand with them, on one page. Each line ends with the number of the source it rests on, and the sources are listed under their numbers; a line with no source is not written.\n\n" +
      "## Where it stands\n\nTwo or three sentences: the stage, what they want, and what happens next and when.\n\n" +
      "## People\n\n- Decides: `[[Person]]`, their role.\n- Champions: `[[Person]]`, their role.\n- Also: `[[Person]]`, their role.\n\n" +
      "## What they asked for\n\n- Each thing they asked for, in their own words, with where they said it.\n\n" +
      "## What we proposed\n\n- The scope and the price, from the version that was sent.\n\n" +
      "## Open questions and risks\n\n- What is still open, and what could go wrong.\n\n" +
      "## Timeline\n\n- YYYY-MM-DD: each call, each document sent, each room visit and signature.\n\n" +
      "## Sources\n\n- `[[Source page]]`: what it is, and when it was read.\n\n" +
      "## Delivery\n\n- Started when a deal is won in Fennec: the deal and the day it was won, then how the work goes.\n",
  },
  {
    title: "Instructions for agents",
    key: INSTRUCTIONS_KEY,
    markdown:
      "---\ntype: instructions\n---\n\n" +
      "How pages are organised and kept where these instructions apply, for every agent (and person) writing there. Change this page to change how agents work.\n\n" +
      "## What lives here\n\n" +
      "- One page for each company, person, project, meeting and decision, each started from the organisation's template of that name.\n" +
      "- Each source (call notes, a document, an email) as a page of its own, left as it was filed.\n\n" +
      "## Rules for every page\n\n" +
      "- Title a person, company, project or decision by the plain name people write in a sentence, so a mention can link to it. Every other name goes in `aliases`.\n" +
      "- Link every person, company, meeting and decision a page names, as `[[Title]]`. Before making a page, search for one by that name or alias.\n" +
      "- Cite where each fact came from, beside the fact and in `sources`. A fact with no source is not written.\n\n" +
      "## Filing a new source\n\n" +
      "1. Save the source as its own page, saying where it came from.\n" +
      "2. Update every page it touches: the summary on top, a dated line on the timeline, and the source beside each claim and in `sources`.\n" +
      "3. Make a page, from its template, for anything the source names that has none yet, and link it.\n\n" +
      "## Before you finish\n\n" +
      "- Where two sources disagree, say so on the page and cite both; never drop a claim without a source.\n",
  },
];

/** The space the starters live in, by name: an admin's to rename or move like any other. */
const STARTER_SPACE_NAME = "Templates";

/** Their text is written for agents, so an empty page's outlines leave them out. */
export const isStarterTemplate = (title: string): boolean => STARTER_TEMPLATES.some((s) => s.title.toLowerCase() === title.trim().toLowerCase());

/** Who the text Vulpes ships is credited to: nobody here, so it is not the first person's writing. */
export const SEED_AUTHOR = "Vulpes Library";

/**
 * By nobody, as an import, so a new person's first steps still wait for a page they wrote and they watch
 * none of it.
 */
export const seededVersion = (firstPersonId: string) => ({ authorIds: [] as string[], channel: "import" as const, imported: { by: firstPersonId, author: SEED_AUTHOR } });

async function writeStarters(tx: Tx, at: { organisationId: string; spaceId: string; authorId: string; mcpSessionId?: string | null; seeded?: boolean }, which: readonly Starter[]): Promise<string[]> {
  const made: string[] = [];
  for (const s of which) {
    const id = await insertPage(tx, { organisationId: at.organisationId, spaceId: at.spaceId, parentId: null, title: s.title, kind: "doc", key: s.key });
    await insertVersion(tx, {
      organisationId: at.organisationId,
      pageId: id,
      markdown: s.markdown,
      ...(at.seeded ? seededVersion(at.authorId) : { authorIds: [at.authorId], channel: at.mcpSessionId ? "mcp" : "editor", mcpSessionId: at.mcpSessionId ?? null }),
      note: "One of Vulpes' starter templates",
    });
    await tx.update(pages).set({ templateScope: "organisation" }).where(eq(pages.id, id));
    await tx.insert(audit).values({ id: newId("aud"), organisationId: at.organisationId, actorId: at.authorId, action: "page.template", subjectKind: "page", subjectId: id, detail: { from: null, to: "organisation", starter: true } });
    made.push(s.title);
  }
  return made;
}

/** A shared space every member can open, of the organisation's first type, managed by `managerId`, in the caller's transaction. */
async function makeStarterSpace(tx: Tx, organisationId: string, managerId: string, name = STARTER_SPACE_NAME): Promise<{ id: string; slug: string }> {
  const [type] = await tx
    .select({ id: spaceTypes.id })
    .from(spaceTypes)
    .where(eq(spaceTypes.organisationId, organisationId))
    .orderBy(sql`(${spaceTypes.legacyKind} = 'team') DESC NULLS LAST`, spaceTypes.position, spaceTypes.key)
    .limit(1);
  if (!type) throw new Error("This organisation has no space types yet: a manager defines one first.");
  const id = newId("spc");
  const slug = await uniqueSlug(tx, organisationId, slugify(name));
  await tx.insert(spaces).values({ id, organisationId, kind: "shared", typeId: type.id, slug, name, visibility: "org", createdBy: null, createdChannel: "editor" });
  await tx.insert(spaceMembers).values({ organisationId, spaceId: id, userId: managerId, spaceRight: "manage" });
  return { id, slug };
}

/** A fresh organisation's starters, with its first person managing their space, and every type following its instructions; in the transaction that made both. */
async function seedStarterTemplates(tx: Tx, organisationId: string, firstPersonId: string): Promise<void> {
  const space = await makeStarterSpace(tx, organisationId, firstPersonId);
  await writeStarters(tx, { organisationId, spaceId: space.id, authorId: firstPersonId, seeded: true }, STARTER_TEMPLATES);
  const [instructions] = await tx.select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, space.id), eq(pages.key, INSTRUCTIONS_KEY), isNull(pages.trashedAt)));
  await tx.update(spaceTypes).set({ instructionsTemplateId: instructions!.id }).where(and(eq(spaceTypes.organisationId, organisationId), isNull(spaceTypes.instructionsTemplateId)));
}

/** The fresh organisation's first space, an admin's to rename like any other. */
export const FIRST_SPACE_NAME = "Wiki";

/** The fresh organisation's own space: its decisions, and the brain's calls with no client. An admin's to rename. */
export const COMPANY_SPACE_NAME = "Company";

/**
 * In the transaction that made the organisation. "Company" is named as the space for calls with no client,
 * and its type lets the brain's agent write there with no member row.
 */
export async function seedFreshOrganisation(tx: Tx, organisationId: string, firstPersonId: string): Promise<void> {
  await seedStarterTemplates(tx, organisationId, firstPersonId);
  const wiki = await makeStarterSpace(tx, organisationId, firstPersonId, FIRST_SPACE_NAME);
  const starter = STARTER_TEMPLATES.find((t) => t.key === INSTRUCTIONS_KEY)!;
  const pageId = await insertPage(tx, { organisationId, spaceId: wiki.id, parentId: null, title: starter.title, kind: "doc", key: INSTRUCTIONS_KEY });
  await insertVersion(tx, { organisationId, pageId, markdown: starter.markdown, ...seededVersion(firstPersonId), note: "The starter instructions for agents: change them to say how this space is kept" });
  const company = await makeStarterSpace(tx, organisationId, firstPersonId, COMPANY_SPACE_NAME);
  await seedAutomaticDefaults(tx, organisationId, company.id);
}

async function missingStarters(db: DbOrTx, viewer: Viewer): Promise<Starter[]> {
  const have = new Set((await organisationTemplates(db, viewer)).map((t) => t.title.trim().toLowerCase()));
  return STARTER_TEMPLATES.filter((s) => !have.has(s.title.toLowerCase()));
}

/** The organisation's types with no instructions for agents: none named, or one that is no longer a live organisation template. */
export async function typesWithoutInstructions(db: DbOrTx, organisationId: string): Promise<SpaceType[]> {
  const types = await listSpaceTypes(db, organisationId);
  const named = types.flatMap((t) => (t.instructionsTemplateId ? [t.instructionsTemplateId] : []));
  const live = new Set(
    named.length
      ? (await db.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, named), eq(pages.templateScope, "organisation"), isNull(pages.trashedAt)))).map((p) => p.id)
      : [],
  );
  return types.filter((t) => !t.instructionsTemplateId || !live.has(t.instructionsTemplateId));
}

export async function starterState(db: DbOrTx, viewer: Viewer): Promise<{ missing: Starter[]; kept: string[]; bare: SpaceType[]; typesKept: string[] }> {
  const missing = await missingStarters(db, viewer);
  const bare = await typesWithoutInstructions(db, viewer.organisationId);
  return {
    missing,
    kept: STARTER_TEMPLATES.filter((s) => !missing.includes(s)).map((s) => s.title),
    bare,
    typesKept: (await listSpaceTypes(db, viewer.organisationId)).filter((t) => !bare.some((b) => b.id === t.id)).map((t) => t.plural),
  };
}

export interface StartersAdded {
  added: string[];
  /** The starters here already (matched by title), left exactly as they are. */
  kept: string[];
  /** Where the new ones went; null when none was made. */
  space: { id: string; slug: string } | null;
  /** The space types, by plural, that follow "Instructions for agents" now. */
  instructed: string[];
  /** The space types, by plural, that had instructions for agents already, left as they are. */
  typesKept: string[];
}

/** Nothing that exists is touched; run again, it adds nothing. */
export async function addStarterTemplates(db: DbOrTx, viewer: Viewer, opts: { mcpSessionId?: string | null } = {}): Promise<StartersAdded> {
  if (viewer.role !== "admin" || viewer.kind === "agent") throw new Error("Only a manager adds the starter templates.");
  const { missing, kept, bare, typesKept } = await starterState(db, viewer);
  if (!missing.length && !bare.length) return { added: [], kept, space: null, instructed: [], typesKept };
  const named = missing.length ? (await listSpaces(db, viewer)).find((s) => s.kind === "shared" && s.name.trim().toLowerCase() === STARTER_SPACE_NAME.toLowerCase() && canEditPages(s)) : undefined;
  return db.transaction(async (tx) => {
    if (opts.mcpSessionId) await changeBy(tx, { id: viewer.id, via: "mcp", session: opts.mcpSessionId });
    let space: { id: string; slug: string } | null = null;
    let added: string[] = [];
    if (missing.length) {
      space = named ? { id: named.id, slug: named.slug } : await makeStarterSpace(tx, viewer.organisationId, viewer.id);
      // A starter whose key the space holds already (a page someone keyed instructions there) is made without it.
      const free = await Promise.all(
        missing.map(async (s) => {
          if (!s.key) return s;
          const [held] = await tx.select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, space!.id), eq(pages.key, s.key), isNull(pages.trashedAt)));
          return held ? { ...s, key: null } : s;
        }),
      );
      added = await writeStarters(tx, { organisationId: viewer.organisationId, spaceId: space.id, authorId: viewer.id, mcpSessionId: opts.mcpSessionId }, free);
      await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: "templates.starters", subjectKind: "space", subjectId: space.id, detail: { added } });
    }
    const title = STARTER_TEMPLATES.find((t) => t.key === INSTRUCTIONS_KEY)!.title.toLowerCase();
    const instructions = (await organisationTemplates(tx, viewer)).find((t) => t.title.trim().toLowerCase() === title);
    const instructed: string[] = [];
    // Through the type's own setting (`defineSpaceType`), checked and audited as Settings, Space types does it.
    if (instructions) {
      for (const t of bare) {
        instructed.push((await defineSpaceType(tx, viewer, { key: t.key, instructionsTemplateId: instructions.id })).type.plural);
        // Over MCP, what the type followed before, against the session, for its revert to put back.
        if (opts.mcpSessionId) {
          await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: INSTRUCTIONS_SET, subjectKind: "space_type", subjectId: t.id, detail: { session: opts.mcpSessionId, from: t.instructionsTemplateId, to: instructions.id } });
        }
      }
    }
    return { added, kept, space, instructed, typesKept };
  });
}

// ---------------------------------------------------------------------------------------------
// Reverting the one step's AI session (lib/ai-sessions/revert.ts): each type's instructions as they were

const INSTRUCTIONS_SET = "space_type.instructions";

export type InstructionsRevertOutcome = "reverted" | "changed-since" | "read-only";

export interface InstructionsRevert {
  key: string;
  plural: string;
  outcome: InstructionsRevertOutcome;
}

export const INSTRUCTIONS_REVERT_WORDS: Record<InstructionsRevertOutcome, { would: string; did: string }> = {
  reverted: { would: "Its instructions for agents would go back to what the type followed before the session.", did: "Its instructions for agents are back to what the type followed before the session." },
  "changed-since": { would: "Left as it is: someone chose its instructions for agents after the session.", did: "Left as it is: someone chose its instructions for agents after the session." },
  "read-only": { would: "Left as it is: only a manager changes a space type.", did: "Left as it is: only a manager changes a space type." },
};

/** Each type the session set, by id: what it followed before the session first set it, and after the session last did. */
async function sessionInstructions(db: DbOrTx, organisationId: string, sessionId: string): Promise<Map<string, { from: string | null; to: string }>> {
  const rows = await db
    .select({ typeId: audit.subjectId, detail: audit.detail })
    .from(audit)
    .where(and(eq(audit.organisationId, organisationId), eq(audit.action, INSTRUCTIONS_SET), sql`${audit.detail}->>'session' = ${sessionId}`))
    .orderBy(asc(audit.createdAt), asc(audit.id));
  const out = new Map<string, { from: string | null; to: string }>();
  for (const r of rows) {
    const d = r.detail as { from: string | null; to: string };
    const earlier = out.get(r.typeId);
    out.set(r.typeId, { from: earlier ? earlier.from : d.from, to: d.to });
  }
  return out;
}

/** Compared in the database, to the microsecond. */
async function chosenSince(db: DbOrTx, organisationId: string, typeId: string, sessionId: string): Promise<boolean> {
  const rows = (await db.execute(sql`
    SELECT 1 FROM audit a
     WHERE a.organisation_id = ${organisationId} AND a.subject_kind = 'space_type' AND a.subject_id = ${typeId}
       AND (a.action = ${INSTRUCTIONS_SET} OR (a.action = 'space_type.update' AND a.detail -> 'instructionsTemplateId' IS NOT NULL))
       AND a.created_at > (SELECT max(s.created_at) FROM audit s
                            WHERE s.organisation_id = ${organisationId} AND s.action = ${INSTRUCTIONS_SET} AND s.subject_id = ${typeId} AND s.detail ->> 'session' = ${sessionId})
     LIMIT 1`)) as unknown as unknown[];
  return rows.length > 0;
}

/** Whether the session set any type's instructions (space types are every member's to see). */
export async function sessionInstructionsSeen(db: Db, reader: Viewer, sessionId: string): Promise<boolean> {
  return (await sessionInstructions(db, reader.organisationId, sessionId)).size > 0;
}

/**
 * Left as it is where someone chose them since, and for a reverter who is not an admin. A template in the
 * trash now is still put back.
 */
export async function revertSessionInstructions(db: Db, person: Viewer, sessionId: string, opts: { dryRun: boolean }): Promise<InstructionsRevert[]> {
  const out: InstructionsRevert[] = [];
  const set = await sessionInstructions(db, person.organisationId, sessionId);
  for (const typeId of [...set.keys()].sort()) {
    const { from, to } = set.get(typeId)!;
    const [type] = await db
      .select({ key: spaceTypes.key, plural: spaceTypes.plural, current: spaceTypes.instructionsTemplateId })
      .from(spaceTypes)
      .where(and(eq(spaceTypes.organisationId, person.organisationId), eq(spaceTypes.id, typeId)));
    if (!type) continue;
    const back = from && (await db.select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, person.organisationId), eq(pages.id, from)))).length ? from : null;
    const said = (outcome: InstructionsRevertOutcome) => out.push({ key: type.key, plural: type.plural, outcome });
    if (type.current === back) said("reverted");
    else if (type.current !== to || (await chosenSince(db, person.organisationId, typeId, sessionId))) said("changed-since");
    else if (person.role !== "admin" || person.kind === "agent") said("read-only");
    else {
      if (!opts.dryRun) {
        await db.transaction(async (tx) => {
          // Only while it is still what the session left: a choice made a moment ago stays.
          const moved = await tx
            .update(spaceTypes)
            .set({ instructionsTemplateId: back, updatedAt: new Date() })
            .where(and(eq(spaceTypes.id, typeId), eq(spaceTypes.instructionsTemplateId, to)))
            .returning({ id: spaceTypes.id });
          if (moved.length) {
            await tx.insert(audit).values({ id: newId("aud"), organisationId: person.organisationId, actorId: person.id, action: INSTRUCTIONS_SET, subjectKind: "space_type", subjectId: typeId, detail: { session: null, from: to, to: back, how: "revert", revertOf: sessionId } });
          }
        });
      }
      said("reverted");
    }
  }
  return out;
}
