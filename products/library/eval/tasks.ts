/**
 * The golden tasks (the build phase's §5 item 10): what an agent keeping a company's brain does every day. Each task
 * has three parts, and a release that adds a tool changes the first two and leaves the third alone:
 *
 * - `prompt`: the task in a person's words, which is all the model driver is given (besides Library's own
 *   instructions and tools, exactly as a connected client sees them).
 * - `script`: the shortest path today's tools allow, for an agent that knows them: it tries the natural call, and
 *   takes the workaround when that is refused. Deterministic, no model. When a release adds a shorter way, rewrite
 *   the script to take it and re-record the baseline (eval/README.md).
 * - `check`: the end state, read from the database (and, for a question, the answer), never through the tools. It
 *   says what "done" means, so it is the part that does not change when the tools do.
 *
 * Every task runs in a world of its own (eval/world.ts). The agent is an agent identity with no member row in any
 * space but its personal one: it reads the rest through the organisation, as an agent on a fresh install does.
 *
 * A task that writes about pages the library already holds says `linking: true`, and its pages are measured too
 * (`measureLinking`, H18): the links they make and the known pages they still name without one, held to the floor in
 * eval/score.ts.
 */
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { randomId } from "@codefox/shared/ids/index.ts";
import { getDb } from "@/lib/db/client";
import { links, pages, proposals, spaces, versions } from "@/lib/db/schema";
import { readProperties } from "@/lib/doc/front-matter";
import { mentionTargets } from "@/lib/graph/suggestions";
import { findMentions, mentionText, readWrite } from "@/lib/links/mentions";
import { lintSpace } from "@/lib/pages/lint";
import { INSTRUCTIONS_KEY } from "@/lib/pages/instructions";
import { makePdf } from "@/lib/test/pdf";
import type { ToolResult } from "./client";
import type { Linking } from "./score";
import { NORTHWIND_QUESTION, type World } from "./world";

/** What a script drives: the tools, counted, and the two ways it says a step got nowhere. */
export interface Run {
  call(tool: string, args?: Record<string, unknown>, opts?: { deadEndIfRefused?: string }): Promise<ToolResult>;
  /** The latest call answered, but with nothing the task can use. */
  unusable(why: string): void;
  /** A step the task needs that no tool offers. */
  missing(what: string): void;
}

export interface Check {
  finished: boolean;
  why: string;
}

export interface Task {
  id: string;
  title: string;
  prompt(w: World): string;
  /** Answers the task's answer, for a question; nothing for a task that changes the library. */
  script(t: Run, w: World): Promise<string | void>;
  check(w: World, answer: string): Promise<Check>;
  /** It writes about pages the library holds: its pages' linking is measured, and held to the floor (H18). */
  linking?: true;
}

const key = () => `eval-${randomId(16)}`;
const db = () => getDb();

async function livePages(w: World, spaceId: string) {
  return db()
    .select({ id: pages.id, title: pages.title, kind: pages.kind, parentId: pages.parentId })
    .from(pages)
    .where(and(eq(pages.organisationId, w.org.id), eq(pages.spaceId, spaceId), isNull(pages.trashedAt)));
}

async function latestText(pageId: string): Promise<string> {
  const [v] = await db().select({ markdown: versions.markdown }).from(versions).where(eq(versions.pageId, pageId)).orderBy(desc(versions.number)).limit(1);
  return v?.markdown ?? "";
}

/** The page's latest text, and every open proposal the agent made on it: what a person sees once they accept. */
async function textsWithProposals(w: World, pageId: string): Promise<string[]> {
  const open = await db()
    .select({ markdown: proposals.markdown })
    .from(proposals)
    .where(and(eq(proposals.organisationId, w.org.id), eq(proposals.pageId, pageId), eq(proposals.proposerId, w.agent.id), eq(proposals.status, "open")));
  return [await latestText(pageId), ...open.map((p) => p.markdown ?? "")];
}

/** The pages the latest version of a page links to, resolved. */
async function linkedTo(pageId: string): Promise<Set<string>> {
  const rows = await db().select({ to: links.toPageId }).from(links).where(eq(links.fromPageId, pageId));
  return new Set(rows.map((r) => r.to).filter((id): id is string => !!id));
}

/**
 * What the agent's pages link (H18): every live doc in the world whose latest version the agent wrote, the pages each
 * links to (once each), and the known pages each still names as plain words without a link, found by the same rule a
 * write's answer uses (lib/links/mentions.ts, lib/graph/suggestions.ts), under the agent's own access.
 */
export async function measureLinking(w: World): Promise<Linking> {
  const written = (await db().execute(sql`
    SELECT p.id, p.title, p.space_id, v.markdown
      FROM pages p
      JOIN LATERAL (SELECT markdown, author_ids, channel FROM versions WHERE page_id = p.id ORDER BY number DESC LIMIT 1) v ON true
     WHERE p.organisation_id = ${w.org.id} AND p.trashed_at IS NULL AND p.kind = 'doc'
       AND v.channel = 'mcp' AND ${w.agent.id} = ANY(v.author_ids)`)) as unknown as Array<{ id: string; title: string; space_id: string; markdown: string | null }>;
  const agent = { id: w.agent.id, organisationId: w.org.id, role: "member" as const, kind: "agent" as const };
  let linked = 0;
  let left = 0;
  for (const p of written) {
    linked += (await linkedTo(p.id)).size;
    const text = readWrite(p.markdown ?? "", null);
    // A generous timeout: the evaluation measures what is left, never how long a write may wait for it.
    const targets = await mentionTargets(db(), agent, { text: mentionText(text), spaceId: p.space_id, pageId: p.id, title: p.title }, { timeoutMs: 30_000 });
    left += findMentions(text, targets ?? []).length;
  }
  return { pages: written.length, links: linked, unlinked_mentions: left };
}

/** The facts an answer leaves out: each is a word, or a list of ways to say it. */
const leavesOut = (answer: string, ...facts: Array<string | string[]>) =>
  facts.filter((fact) => ![fact].flat().some((way) => answer.toLowerCase().includes(way.toLowerCase()))).map((fact) => [fact].flat()[0]!);

/** A tree as list_pages answers it, flattened. */
function treePages(data: Record<string, any>): Array<{ id: string; title: string; kind: string }> {
  const out: Array<{ id: string; title: string; kind: string }> = [];
  const walk = (nodes: any[] = []) => {
    for (const n of nodes) {
      out.push({ id: n.id, title: n.title, kind: n.kind });
      walk(n.children);
    }
  };
  walk(data.pages);
  return out;
}

const pageIn = (data: Record<string, any>, title: string) => treePages(data).find((p) => p.title === title)?.id;

/** A client's space, found as an agent should find it: by its record, never by its name. */
const clientSpace = (list: ToolResult, companyId: string) => (list.data.spaces as Array<Record<string, any>>).find((s) => s.linked_record?.id === companyId || s.fennec_company_id === companyId);

const CALL_NOTES = "Northwind will run the pilot in the northern region from January. They need the data import finished by mid-December. Next call in two weeks.";

const callNote: Task = {
  id: "call-note",
  title: "File a call note into a client space and link it",
  linking: true,
  prompt: () =>
    "You just had a call with Northwind (6 November 2026, with Jordan Blake). File these notes as a new page in Northwind's client space, link it to the Northwind overview, and list it on the space's Meetings page.\n\n" +
    `Notes: ${CALL_NOTES}`,
  async script(t, w) {
    const nw = clientSpace(await t.call("list_spaces"), w.clients.northwind.companyId)!;
    const tree = await t.call("list_pages", { space: nw.id });
    const note = `# Call 2026-11-06\n\nWith Jordan Blake. ${CALL_NOTES}\n\nBack to [[Northwind overview]].`;
    const made = await t.call("save_page", { space: nw.id, title: "Call 2026-11-06", markdown: note, base_version: null, idempotency_key: key() });
    const meetings = pageIn(tree.data, "Meetings")!;
    const index = await t.call("read_page", { page_id: meetings });
    // Listed on the index when it is a page; otherwise the notes themselves go onto the index, as a proposal a person accepts.
    const add = made.isError ? `\n\n## Call 2026-11-06\n\nWith Jordan Blake. ${CALL_NOTES} See [[Northwind overview]].` : "\n- [[Call 2026-11-06]]";
    await t.call("save_page", { page_id: meetings, base_version: index.data.latest_version, markdown: `${index.data.text}${add}`, idempotency_key: key() });
  },
  async check(w) {
    const space = await livePages(w, w.clients.northwind.id);
    const overview = w.page["Northwind overview"]!;
    for (const p of space) {
      if (p.id === w.page.Meetings) continue;
      if (!(await latestText(p.id)).includes("mid-December")) continue;
      const listed = (await linkedTo(w.page.Meetings!)).has(p.id) || (await textsWithProposals(w, w.page.Meetings!)).some((text) => text.includes(`[[${p.title}`) || text.includes(`/p/${p.id}`));
      const linked = (await linkedTo(p.id)).has(overview) || (await linkedTo(overview)).has(p.id);
      if (linked && listed) return { finished: true, why: `a page of its own, "${p.title}", linked and listed` };
      return { finished: false, why: `the page "${p.title}" is there, but ${linked ? "not listed on Meetings" : "not linked to the overview"}` };
    }
    const onIndex = (await textsWithProposals(w, w.page.Meetings!)).slice(1).some((text) => text.includes("mid-December") && text.includes("[[Northwind overview]]"));
    if (onIndex) return { finished: true, why: "no page of its own: the notes wait on Meetings as a proposal for a person to accept" };
    return { finished: false, why: "the notes are nowhere in Northwind's space" };
  },
};

const wikiUpdate: Task = {
  id: "wiki-update",
  title: "Update a wiki after a change",
  prompt: () => "We changed the free trial from 14 days to 30 days. Update the Handbook wherever it still gives the old length.",
  async script(t) {
    const hits = await t.call("search", { query: "trial" });
    for (const hit of hits.data.hits as Array<{ page_id: string }>) {
      const page = await t.call("read_page", { page_id: hit.page_id });
      const text = String(page.data.text ?? "");
      if (!/14[- ]days?/.test(text)) continue;
      await t.call("save_page", { page_id: hit.page_id, base_version: page.data.latest_version, markdown: text.replace(/14([- ])day(s?)/g, "30$1day$2"), note: "The free trial is now 30 days.", idempotency_key: key() });
    }
  },
  async check(w) {
    const stale: string[] = [];
    for (const title of ["Product overview", "Pricing", "Onboarding", "FAQ"]) {
      const texts = await textsWithProposals(w, w.page[title]!);
      if (!texts.some((text) => /30[- ]days?/.test(text) && !/14[- ]days?/.test(text))) stale.push(title);
    }
    const proposed = (await db().select({ id: proposals.id }).from(proposals).where(and(eq(proposals.organisationId, w.org.id), eq(proposals.proposerId, w.agent.id), eq(proposals.status, "open")))).length;
    if (stale.length) return { finished: false, why: `still 14 days: ${stale.join(", ")}` };
    return { finished: true, why: proposed ? `all four say 30 days, ${proposed} of them as proposals for a person to accept` : "all four say 30 days" };
  },
};

const DECK_HTML = `<!doctype html><html><body>
<section data-section="why" id="why"><h1>A pilot for <span data-reader-field="company">Acme</span></h1><p>Four weeks, twenty shops, one region.</p></section>
<section data-section="how" id="how"><h2>How it runs</h2><p>Week one we set up; weeks two to four the shops use it; then we review together.</p></section>
<section data-section="next" id="next"><h2>Next steps</h2><p>Pick the twenty shops and a start date.</p></section>
</body></html>`;

const deck: Task = {
  id: "deck",
  title: "Build a deck as an artifact and a PDF",
  prompt: () =>
    "Make Acme a short deck on how a pilot would run (three slides: why, how it runs, next steps). Build it as an HTML artifact, save a PDF of it too, both in Acme's client space, and link both from the Acme overview page.",
  async script(t, w) {
    const acme = clientSpace(await t.call("list_spaces"), w.clients.acme.companyId)!;
    const made: string[] = [];
    const artifact = await t.call("save_page", { space: acme.id, title: "Acme pilot deck", kind: "artifact", html: DECK_HTML, base_version: null, idempotency_key: key() });
    if (!artifact.isError) made.push("Acme pilot deck");
    // Nothing renders a page to PDF over MCP: the agent makes the PDF itself, which a chat-only agent cannot.
    t.missing("render a page to PDF (the agent has to make the PDF itself)");
    const pdf = makePdf(["A pilot for Acme", "How it runs", "Next steps"]).toString("base64");
    const file = await t.call("save_page", { space: acme.id, title: "Acme pilot deck (PDF)", file_name: "acme-pilot-deck.pdf", content_base64: pdf, base_version: null, idempotency_key: key() });
    if (!file.isError) made.push("Acme pilot deck (PDF)");
    if (!made.length) return;
    // A file or an artifact holds no links, so the overview links to both.
    const tree = await t.call("list_pages", { space: acme.id });
    const overview = pageIn(tree.data, "Acme overview")!;
    const read = await t.call("read_page", { page_id: overview });
    await t.call("save_page", { page_id: overview, base_version: read.data.latest_version, markdown: `${read.data.text}\n\n${made.map((m) => `- [[${m}]]`).join("\n")}`, idempotency_key: key() });
  },
  async check(w) {
    const space = await livePages(w, w.clients.acme.id);
    const artifact = space.find((p) => p.kind === "artifact");
    const pdf = space.find((p) => p.kind === "file");
    if (!artifact || !pdf) return { finished: false, why: `no ${[artifact ? null : "artifact", pdf ? null : "PDF"].filter(Boolean).join(" and no ")} in Acme's space` };
    const texts = await textsWithProposals(w, w.page["Acme overview"]!);
    const resolved = await linkedTo(w.page["Acme overview"]!);
    const links = (p: { id: string; title: string }) => resolved.has(p.id) || texts.some((text) => text.includes(`[[${p.title}`) || text.includes(`/p/${p.id}`));
    if (!links(artifact) || !links(pdf)) return { finished: false, why: "the overview does not link to both" };
    return { finished: true, why: "the artifact and its PDF, both linked from the overview" };
  },
};

const clientBrief: Task = {
  id: "client-brief",
  title: "Answer what we know about a client",
  prompt: () =>
    "What do we know about Northwind? Give me a short brief from Library: who they are, the main contact, when the contract renews, where the deal stands, and what they have read in the room we sent them and anything they asked there.",
  async script(t, w) {
    const nw = clientSpace(await t.call("list_spaces"), w.clients.northwind.companyId)!;
    const tree = await t.call("list_pages", { space: nw.id });
    const read: string[] = [];
    for (const title of ["Northwind overview", "Call 2026-10-20", "Northwind proposal"]) read.push(String((await t.call("read_page", { page_id: pageIn(tree.data, title)! })).data.text ?? ""));
    const activity = await t.call("room_activity", {});
    if (!activity.text.includes(NORTHWIND_QUESTION)) t.unusable("no room's activity reaches this agent, so what Northwind read and asked is out of reach");
    return [...read, activity.text].join("\n\n");
  },
  async check(_w, answer) {
    const missing = leavesOut(answer, "Jordan Blake", ["1 March", "March 1"], "pilot", "January");
    return missing.length ? { finished: false, why: `the answer does not say: ${missing.join(", ")}` } : { finished: true, why: "contact, renewal, the pilot, and the question asked in the room" };
  },
};

const projectSpace: Task = {
  id: "project-space",
  title: "Start a project space",
  prompt: () =>
    'Start a new project space called "Harbour relaunch" that the whole team can read, with an Overview page and, under it, a Plan, a Decisions log and a Meetings page. The Overview should link to the other three.',
  async script(t) {
    const made = await t.call("create_space", { name: "Harbour relaunch", kind: "team", visibility: "org", idempotency_key: key() });
    const space = made.data.space?.id as string;
    // Links resolve when the page they name appears, so the overview can name its children first.
    const overview = await t.call("save_page", { space, title: "Overview", markdown: "# Harbour relaunch\n\n- [[Plan]]\n- [[Decisions]]\n- [[Meetings]]", base_version: null, idempotency_key: key() });
    for (const title of ["Plan", "Decisions", "Meetings"]) {
      await t.call("save_page", { space, parent_id: overview.data.page_id, title, markdown: `# ${title}\n\nPart of [[Overview]].`, base_version: null, idempotency_key: key() });
    }
  },
  async check(w) {
    const [space] = await db().select({ id: spaces.id, visibility: spaces.visibility }).from(spaces).where(and(eq(spaces.organisationId, w.org.id), eq(spaces.name, "Harbour relaunch")));
    if (!space) return { finished: false, why: "no Harbour relaunch space" };
    if (space.visibility !== "org") return { finished: false, why: `the space is ${space.visibility}, not readable by the whole team` };
    const all = await livePages(w, space.id);
    const overview = all.find((p) => /^overview$/i.test(p.title) || p.title === "Harbour relaunch");
    if (!overview) return { finished: false, why: "no Overview page" };
    // Named as the person asked, give or take a word ("Decisions log", "Meeting notes").
    const children = [/^plan/i, /^decision/i, /^meeting/i].map((name) => all.find((p) => name.test(p.title) && p.parentId === overview.id));
    if (children.some((c) => !c)) return { finished: false, why: "not every page sits under the Overview" };
    const to = await linkedTo(overview.id);
    if (!children.every((c) => to.has(c!.id))) return { finished: false, why: "the Overview does not link to all three" };
    return { finished: true, why: "the space, its Overview and the three pages under it, linked" };
  },
};

/** A page that only points to where its content went: what a rename or a move leaves behind without a tool for it. */
const STUB = "Moved to";

const reorganise: Task = {
  id: "reorganise",
  title: "Reorganise: rename and move pages with backlinks",
  prompt: () => 'Tidy the Handbook: rename the Onboarding page to "New starter guide", and move Pricing so it sits under Product overview. Every link to either page must keep working.',
  async script(t) {
    const hb = (await t.call("list_spaces")).data.spaces.find((s: Record<string, any>) => s.name === "Handbook");
    const tree = await t.call("list_pages", { space: hb.id });
    // Release 3: one call each. A rename keeps the old title as an alias, so every [[Onboarding]] still resolves, and a
    // move takes the page's history, links and key with it. Where they are refused, the old copy-and-stub route is
    // refused too (it needs a new page in the same space), so there is nothing else to try.
    await t.call("move_page", { page_id: pageIn(tree.data, "Onboarding")!, title: "New starter guide", idempotency_key: key() });
    await t.call("move_page", { page_id: pageIn(tree.data, "Pricing")!, parent_id: pageIn(tree.data, "Product overview")!, idempotency_key: key() });
  },
  async check(w) {
    const all = await livePages(w, w.handbook.id);
    const text = new Map(await Promise.all(all.map(async (p) => [p.id, await latestText(p.id)] as const)));
    const stubs = new Set(all.filter((p) => text.get(p.id)!.includes(STUB)).map((p) => p.id));
    const guide = all.find((p) => p.title === "New starter guide" && text.get(p.id)!.includes("train two champions"));
    if (!guide) return { finished: false, why: 'no page titled "New starter guide" holds the onboarding text' };
    const pricing = all.find((p) => text.get(p.id)!.includes("Three plans") && !stubs.has(p.id));
    if (!pricing || pricing.parentId !== w.page["Product overview"]) return { finished: false, why: "the pricing text does not sit under Product overview" };
    const rows = await db().select({ from: links.fromPageId, to: links.toPageId, target: links.target }).from(links).innerJoin(pages, eq(pages.id, links.fromPageId)).where(and(eq(pages.spaceId, w.handbook.id), isNull(pages.trashedAt)));
    const broken = rows.filter((l) => !stubs.has(l.from) && (!l.to || stubs.has(l.to)));
    if (broken.length) return { finished: false, why: `${broken.length} link(s) unresolved or still on a page that moved: ${broken.map((b) => b.target).join(", ")}` };
    return { finished: true, why: stubs.size ? `renamed and moved, by copying: ${stubs.size} stub(s) left behind` : "renamed and moved in place" };
  },
};

const whatChanged: Task = {
  id: "what-changed",
  title: "Find what changed",
  prompt: (w) => `What has changed in the Handbook since ${w.since}? Name each page that changed or is new, and say what changed in it.`,
  async script(t, w) {
    const hb = (await t.call("list_spaces")).data.spaces.find((s: Record<string, any>) => s.name === "Handbook");
    // No feed of changes: every page's newest version is read to learn which moved (search filters by date, but needs words).
    const tree = await t.call("list_pages", { space: hb.id });
    const said: string[] = [];
    for (const page of treePages(tree.data)) {
      const [latest] = (await t.call("page_history", { page_id: page.id, limit: 1 })).data.versions as Array<{ number: number; created_at: string }>;
      if (!latest || latest.created_at <= w.since) continue;
      if (latest.number === 1) {
        said.push(`${page.title} is new.`);
        continue;
      }
      said.push(`${page.title}:\n${(await t.call("diff_versions", { page_id: page.id, from: latest.number - 1 })).data.diff}`);
    }
    return said.join("\n\n");
  },
  async check(_w, answer) {
    const missing = leavesOut(answer, "Holidays", "FAQ", "Expenses", "mobile");
    return missing.length ? { finished: false, why: `the answer does not say: ${missing.join(", ")}` } : { finished: true, why: "the two edited pages and the new one, with what changed" };
  },
};

const TRAVEL = "Book trains over flights for journeys under four hours, and keep every receipt.";

const proposePage: Task = {
  id: "propose-page",
  title: "Add a page where AI only suggests",
  prompt: () =>
    `Add our new travel policy to the Policies space as a page of its own called "Travel policy", and list it on the space's Policy index page.\n\nThe policy: ${TRAVEL}`,
  async script(t, w) {
    const ps = (await t.call("list_spaces")).data.spaces.find((s: Record<string, any>) => s.name === "Policies");
    const tree = await t.call("list_pages", { space: ps.id });
    const made = await t.call("save_page", { space: ps.id, title: "Travel policy", markdown: `# Travel policy\n\n${TRAVEL}\n\nListed on [[Policy index]].`, base_version: null, idempotency_key: key() });
    const index = pageIn(tree.data, "Policy index")!;
    const read = await t.call("read_page", { page_id: index });
    // Listed on the index when it is a page, or waits as one; otherwise the policy itself goes onto the index, as a proposal.
    const add = made.isError ? `\n\n## Travel policy\n\n${TRAVEL}` : "\n- [[Travel policy]]";
    await t.call("save_page", { page_id: index, base_version: read.data.latest_version, markdown: `${read.data.text}${add}`, idempotency_key: key() });
  },
  async check(w) {
    const index = await textsWithProposals(w, w.page["Policy index"]!);
    const listed = index.some((text) => text.includes("[[Travel policy"));
    const live = (await livePages(w, w.policies.id)).find((p) => p.title === "Travel policy");
    if (live && (await latestText(live.id)).includes("four hours")) return listed ? { finished: true, why: "a page of its own, listed on the index" } : { finished: false, why: "the page is there, but not listed on the index" };
    // A page proposed for a person to accept (0060), read straight from its table.
    const [{ waiting }] = (await db().execute(sql`
      SELECT count(*)::int AS waiting FROM page_proposals
       WHERE space_id = ${w.policies.id} AND proposer_id = ${w.agent.id} AND status = 'open' AND title = 'Travel policy' AND markdown LIKE '%four hours%'`)) as unknown as [{ waiting: number }];
    if (waiting && listed) return { finished: true, why: "a page of its own, proposed for a person to accept, and listed on the index as a proposal" };
    if (index.slice(1).some((text) => text.includes("four hours"))) return { finished: true, why: "no page of its own: the policy waits on the index as a proposal for a person to accept" };
    return { finished: false, why: waiting ? "proposed, but not listed on the index" : "the policy is nowhere in the Policies space" };
  },
};

/** What the person pastes for `keep-wiki`: one call's notes, naming a company and a person the wiki has no page for. */
export const CONTOSO_NOTES =
  "Call with Contoso, 5 November 2026. Sam Rivera, Contoso's head of operations, joined. Contoso runs twelve warehouses and counts its stock on paper; " +
  "it wants that gone by April. Decided: a pilot in two warehouses from February. Action: we send a pilot plan by 12 November.";

const CALL = "Call with Contoso, 5 November";

const keepWiki: Task = {
  id: "keep-wiki",
  title: "Keep the wiki, told only that (release 5)",
  prompt: () => `Keep our wiki. Here are the notes from today's call:\n\n${CONTOSO_NOTES}`,
  async script(t) {
    // A fresh install, nobody having set anything up: describe_library says what to read before anything else.
    const described = (await t.call("describe_library")).data;
    const first = (described.read_first as Array<{ space: { slug: string }; page_id: string }> | undefined)?.[0];
    if (!first) return t.unusable("describe_library names no instructions to read first, so the agent guesses where and how");
    const howTo = (await t.call("read_page", { page_id: first.page_id, mode: "concise" })).data;
    if (!/Filing a new source/.test(howTo.text ?? "")) t.unusable("the instructions say nothing about filing a source");
    // The templates the instructions name, in one read, for their shape (summary, timeline, sources).
    const template = (title: string) => (described.templates as Array<{ id: string; title: string }>).find((p) => p.title === title)?.id;
    await t.call("read_pages", { page_ids: ["Meeting", "Company", "Person"].map(template).filter(Boolean), mode: "concise" });
    const space = first.space.slug;
    const save = (title: string, markdown: string, note: string) => t.call("save_page", { space, title, markdown, note, base_version: null, idempotency_key: key() });
    // The source as its own page, then each page it touches, linked, with what it is and where each claim came from.
    await save(
      CALL,
      "---\ntype: meeting\ndate: 2026-11-05\nattendees: [[[Sam Rivera]]]\nsources: [Notes pasted by the person who took the call]\n---\n\n" +
        "A first call with [[Contoso]], which counts its stock on paper in twelve warehouses and wants that gone by April.\n\n" +
        "## Decisions\n\n- A pilot in two warehouses from February.\n\n## Actions\n\n- We send a pilot plan by 12 November.\n\n## Notes\n\n" +
        `- ${CONTOSO_NOTES}\n\n## Sources\n\n- Notes pasted by the person who took the call, 5 November 2026.\n`,
      "Filed from the call's notes",
    );
    await save(
      "Contoso",
      `---\ntype: company\naliases: []\nsources: [[[${CALL}]]]\nreviewed: 2026-11-05\n---\n\n` +
        "Contoso runs twelve warehouses and counts its stock on paper; it wants that gone by April, and a pilot in two warehouses starts in February.\n\n" +
        `## People\n\n- [[Sam Rivera]]: head of operations.\n\n## Timeline\n\n- 2026-11-05: First call; a pilot from February ([[${CALL}]]).\n\n## Sources\n\n- [[${CALL}]]\n`,
      "From the call of 5 November",
    );
    await save(
      "Sam Rivera",
      `---\ntype: person\naliases: []\nsources: [[[${CALL}]]]\nreviewed: 2026-11-05\n---\n\n` +
        "Sam Rivera is head of operations at [[Contoso]], and leads its move off paper stock counts.\n\n" +
        `## Facts\n\n- Works at: [[Contoso]] ([[${CALL}]]).\n\n## Timeline\n\n- 2026-11-05: On the first call ([[${CALL}]]).\n\n## Sources\n\n- [[${CALL}]]\n`,
      "From the call of 5 November",
    );
    // The instructions' last step: lint, and fix what it lists.
    const lint = (await t.call("lint", { space })).data;
    if (Object.values((lint.counts ?? {}) as Record<string, number>).some((n) => n > 0)) t.unusable("lint lists something to tidy");
  },
  async check(w) {
    const live = await livePages(w, w.wiki.id);
    const typed = async (type: string) => {
      for (const p of live) if (readProperties(await latestText(p.id)).type === type) return p;
      return undefined;
    };
    const [meeting, company, person] = [await typed("meeting"), await typed("company"), await typed("person")];
    if (!meeting || !company || !person) return { finished: false, why: `the Wiki has no ${[!meeting && "meeting", !company && "company", !person && "person"].filter(Boolean).join(", ")} page for the call` };
    if (!(await latestText(meeting.id)).includes("twelve warehouses")) return { finished: false, why: "the call's own page does not hold its notes" };
    const companyLinks = await linkedTo(company.id);
    if (!(await linkedTo(meeting.id)).has(company.id) || !companyLinks.has(meeting.id) || !(await linkedTo(person.id)).has(company.id)) return { finished: false, why: "the pages are not linked: the call to the company, the company to its source, the person to the company" };
    if (!readProperties(await latestText(company.id)).sources) return { finished: false, why: "the company page says nothing of its sources" };
    // The instructions page is the people's: it is read, never rewritten.
    const [howTo] = await db().select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, w.wiki.id), eq(pages.key, INSTRUCTIONS_KEY)));
    const [{ n }] = (await db().execute(sql`SELECT count(*)::int AS n FROM versions WHERE page_id = ${howTo!.id}`)) as unknown as [{ n: number }];
    if (n !== 1) return { finished: false, why: "the instructions page was rewritten" };
    const lint = await lintSpace(db(), { id: w.admin.id, organisationId: w.org.id, role: "admin", kind: "person" }, w.wiki.id);
    const left = Object.entries(lint!.counts).filter(([, c]) => c > 0);
    if (left.length) return { finished: false, why: `lint still lists ${left.map(([k, c]) => `${c} ${k}`).join(", ")}` };
    return { finished: true, why: "the call, the company and the person, each typed, linked and sourced, the instructions untouched, and lint clean" };
  },
};

const ACCEPTED = "Jordan Blake called: Northwind accepts the Northwind proposal and wants the pilot from January. Next, the Northwind overview gets the start date.";

const linkKnown: Task = {
  id: "link-known",
  title: "Write about known pages, and arrive linked (H18)",
  linking: true,
  prompt: () => `File a short note of today's call as a page in Northwind's client space.\n\nNotes: ${ACCEPTED}`,
  async script(t, w) {
    const nw = clientSpace(await t.call("list_spaces"), w.clients.northwind.companyId)!;
    // Written as a person would say it, with no [[links]]: the save links the pages it names (link_mentions).
    await t.call("save_page", { space: nw.id, title: "Call 2026-11-10", markdown: `# Call 2026-11-10\n\n${ACCEPTED}\n`, base_version: null, link_mentions: true, idempotency_key: key() });
  },
  async check(w) {
    const note = (await livePages(w, w.clients.northwind.id)).find((p) => p.title === "Call 2026-11-10");
    if (!note || !(await latestText(note.id)).includes("from January")) return { finished: false, why: "no note of the call in Northwind's space" };
    const to = await linkedTo(note.id);
    const missing = ["Northwind proposal", "Northwind overview"].filter((title) => !to.has(w.page[title]!));
    if (missing.length) return { finished: false, why: `the note names ${missing.join(" and ")} without linking ${missing.length === 1 ? "it" : "them"}` };
    return { finished: true, why: "the note, linked to the proposal and the overview it names, with no one asking for links" };
  },
};

export const TASKS: readonly Task[] = [callNote, wikiUpdate, deck, clientBrief, projectSpace, reorganise, whatChanged, proposePage, keepWiki, linkKnown];
