/**
 * The search, links and graph load fixture (design §15.4): a space of N pages (50,000 by default,
 * the budget's space) written as the product writes them, then the budgets measured against it.
 *
 *   node --import tsx scripts/search-load.ts seed [pages]   a new organisation, filled; prints its id
 *   node --import tsx scripts/search-load.ts measure [org]  p50/p95/max per read (the newest load org by default)
 *
 * Needs DATABASE_URL, BASE_URL and APP_SECRET (lib/config/env.ts), and a database with room: 50,000
 * pages take about 1 GB with the index. Every page is a doc of 150 to 600 words drawn from a skewed
 * vocabulary (so some words are on most pages and some on a handful), with a heading or two, five
 * links on average to other pages (some typed, some to pages that do not exist), and a tree 100 wide.
 * Pages and versions go in by insert; each version is then indexed by `indexDocVersion`, exactly as
 * the write path indexes one. A second, private space holds 1,000 pages the measuring member cannot
 * read, so every query pays for its access filter.
 */
import { orgIdForDomain } from "@codefox/shared/tenancy/domains.ts";
import { desc, like, sql } from "drizzle-orm";
import { closeDb, getDb } from "@/lib/db/client";
import { organisations, pages, spaceMembers, spaces, users, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { ensureDefaultSpaceTypes, spaceTypeBy } from "@/lib/spaces/types";
import { localGraph, wholeGraph } from "@/lib/graph/query";
import { graphMap, pathBetween } from "@/lib/graph/walk";
import { backlinks, related } from "@/lib/links/queries";
import { indexDocVersion } from "@/lib/search/index";
import { search, searchPages } from "@/lib/search/query";
import type { Viewer } from "@/lib/spaces/access";

/** A small seeded generator, so a fixture is the same every time. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYLLABLES = "ka lo mi ne ru sa te vo zi pa ber den fal gor hin jut kem lun mor nis pel quor rand sil tov ul ven wex yor zan".split(" ");
const COMMON = "the and of to in for on with that this is are we our by from at as be will can not team plan price client deal quote policy review".split(" ");

function vocabulary(random: () => number, size: number): string[] {
  const words = new Set<string>();
  while (words.size < size) {
    const n = 2 + Math.floor(random() * 3);
    let w = "";
    for (let i = 0; i < n; i++) w += SYLLABLES[Math.floor(random() * SYLLABLES.length)];
    words.add(w);
  }
  return [...words];
}

/** Rank `floor(n * r^3)`: a few words everywhere, most words rare. */
const skewed = (random: () => number, words: string[]) => words[Math.floor(words.length * random() ** 3)]!;

function sentence(random: () => number, words: string[], extra?: string): string {
  const n = 6 + Math.floor(random() * 14);
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(random() < 0.35 ? COMMON[Math.floor(random() * COMMON.length)]! : skewed(random, words));
  if (extra) out.splice(Math.floor(random() * out.length), 0, extra);
  const s = out.join(" ");
  return s[0]!.toUpperCase() + s.slice(1) + ".";
}

async function seed(total: number) {
  const db = getDb();
  const random = rng(20261030);
  const words = vocabulary(random, 8000);
  const tag = Math.floor(Date.now() / 1000).toString(36);
  const domain = `load-${tag}.test`;
  const org = orgIdForDomain(domain);
  await db.insert(organisations).values({ id: org, domain, name: "Load test" });
  const authors = Array.from({ length: 6 }, () => newId("usr"));
  await db.insert(users).values(authors.map((id, i) => ({ id, organisationId: org, email: `${id.toLowerCase()}@${domain}`, name: `Author ${i}`, role: i === 0 ? ("admin" as const) : ("member" as const) })));
  const team = newId("spc");
  const vault = newId("spc");
  await ensureDefaultSpaceTypes(db, org);
  const typeId = (await spaceTypeBy(db, org, { legacyKind: "team" }))!.id;
  await db.insert(spaces).values([
    { id: team, organisationId: org, kind: "shared", typeId, slug: "wiki", name: "Wiki", visibility: "org", createdChannel: "import" },
    { id: vault, organisationId: org, kind: "shared", typeId, slug: "vault", name: "Vault", visibility: "private", createdChannel: "import" },
  ]);
  await db.insert(spaceMembers).values([
    { organisationId: org, spaceId: team, userId: authors[0]!, spaceRight: "manage" },
    { organisationId: org, spaceId: vault, userId: authors[0]!, spaceRight: "manage" },
  ]);

  const VAULT = 1000;
  type Seeded = { id: string; spaceId: string; parentId: string | null; title: string };
  const all: Seeded[] = [];
  const titles = new Set<string>();
  for (let i = 0; i < total + VAULT; i++) {
    const spaceId = i < total ? team : vault;
    let title: string;
    do title = `${skewed(random, words)} ${skewed(random, words)} ${Math.floor(random() * 1000)}`.replace(/^./, (c) => c.toUpperCase());
    while (titles.has(title));
    titles.add(title);
    const base = i < total ? 0 : total;
    const local = i - base;
    // 100 top-level pages, each the parent of the next 99 (and so on down), in either space.
    const parentId = local < 100 ? null : all[base + Math.floor((local - 100) / 99)]!.id;
    all.push({ id: newId("pge"), spaceId, parentId, title });
  }

  const started = Date.now();
  const BATCH = 500;
  for (let at = 0; at < all.length; at += BATCH) {
    const chunk = all.slice(at, at + BATCH);
    await db.insert(pages).values(chunk.map((p, i) => ({ id: p.id, organisationId: org, spaceId: p.spaceId, parentId: p.parentId, sortKey: `a${String(at + i).padStart(6, "0")}`, kind: "doc" as const, title: p.title })));
  }
  console.log(`pages: ${all.length} in ${((Date.now() - started) / 1000).toFixed(1)}s`);

  const inTeam = all.filter((p) => p.spaceId === team);
  const docOf = (p: Seeded) => {
    const pick = () => inTeam[Math.floor(inTeam.length * random() ** 2)]!.title;
    const typed = random() < 0.3 ? `---\nsupersedes: [[${pick()}]]\ntags: [${skewed(random, words)}]\n---\n\n` : "";
    const blocks = [`# ${p.title}`];
    const paragraphs = 3 + Math.floor(random() * 6);
    for (let k = 0; k < paragraphs; k++) {
      if (k === 2) blocks.push(`## ${sentence(random, words).slice(0, 40)}`);
      const links = random() < 0.6 ? [`[[${pick()}]]`] : random() < 0.1 ? [`[[Missing ${skewed(random, words)}]]`] : [];
      blocks.push([sentence(random, words, links[0]), sentence(random, words), sentence(random, words)].join(" "));
    }
    return typed + blocks.join("\n\n") + "\n";
  };

  let done = 0;
  const work = all.map((p) => ({ p, markdown: docOf(p) }));
  const lanes = 4;
  await Promise.all(
    Array.from({ length: lanes }, async (_, lane) => {
      for (let at = lane * BATCH; at < work.length; at += lanes * BATCH) {
        const chunk = work.slice(at, at + BATCH);
        await db.transaction(async (tx) => {
          const rows = chunk.map(({ p, markdown }) => ({ id: newId("ver"), organisationId: org, pageId: p.id, number: 1, markdown, authorIds: [authors[1 + Math.floor(random() * 5)]!], channel: "import" as const }));
          await tx.insert(versions).values(rows);
          for (const r of rows) await indexDocVersion(tx, { id: r.id, organisationId: org, pageId: r.pageId, number: 1, markdown: r.markdown });
        });
        done += chunk.length;
        if (done % 5000 < BATCH) console.log(`indexed ${done} (${((Date.now() - started) / 1000).toFixed(0)}s)`);
      }
    }),
  );
  await db.execute(sql`ANALYZE`);
  console.log(`seeded ${org}: ${total} pages in Wiki, ${VAULT} in Vault, in ${((Date.now() - started) / 1000).toFixed(0)}s`);
}

function percentiles(ms: number[]) {
  const s = [...ms].sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]!;
  return { n: s.length, p50: at(0.5).toFixed(1), p95: at(0.95).toFixed(1), max: s[s.length - 1]!.toFixed(1) };
}

async function timed<T>(into: number[], fn: () => Promise<T>): Promise<T> {
  const t = performance.now();
  const out = await fn();
  into.push(performance.now() - t);
  return out;
}

async function measure(orgArg?: string) {
  const db = getDb();
  const [org] = orgArg
    ? [{ id: orgArg }]
    : await db.select({ id: organisations.id }).from(organisations).where(like(organisations.domain, "load-%")).orderBy(desc(organisations.createdAt)).limit(1);
  if (!org) throw new Error("no load organisation: run `seed` first");
  const members = await db.execute(sql`SELECT id, role FROM users WHERE organisation_id = ${org.id} ORDER BY role, id`);
  const member = (members as unknown as Array<{ id: string; role: "admin" | "member" }>).find((u) => u.role === "member")!;
  const viewer: Viewer = { id: member.id, organisationId: org.id, role: "member" };
  const sample = (await db.execute(sql`
    SELECT p.id, p.title, p.space_id, ps.body FROM pages p JOIN page_search ps ON ps.page_id = p.id
     WHERE p.organisation_id = ${org.id} AND p.space_id = (SELECT id FROM spaces WHERE organisation_id = ${org.id} AND slug = 'wiki')
     ORDER BY md5(p.id) LIMIT 200`)) as unknown as Array<{ id: string; title: string; space_id: string; body: string }>;
  const random = rng(7);
  const wordsOf = (s: string) => s.split(/[^a-z]+/i).filter((w) => w.length > 3);
  const pick = <T>(xs: T[]) => xs[Math.floor(random() * xs.length)]!;

  const kinds: Record<string, () => string> = {
    "common word": () => pick(["team", "price", "client", "policy", "review", "quote"]),
    "body word": () => pick(wordsOf(pick(sample).body)),
    "two words": () => `${pick(wordsOf(pick(sample).body))} ${pick(wordsOf(pick(sample).body))}`,
    "title words": () => pick(sample).title.split(" ").slice(0, 2).join(" "),
    "typing a prefix": () => pick(wordsOf(pick(sample).body)).slice(0, 3),
    "no match": () => `qqq${Math.floor(random() * 1e6)}`,
  };
  // Warm the cache once, as a running server's would be.
  for (const k of Object.values(kinds)) await search(db, viewer, k());

  const all: number[] = [];
  const results: Record<string, unknown> = {};
  for (const [name, make] of Object.entries(kinds)) {
    const ms: number[] = [];
    let total = 0;
    for (let i = 0; i < 40; i++) total += (await timed(ms, () => search(db, viewer, make()))).total;
    all.push(...ms);
    results[`search: ${name}`] = { ...percentiles(ms), meanMatches: Math.round(total / 40) };
  }
  const author = (members as unknown as Array<{ id: string; role: string }>).filter((u) => u.role === "member").at(-1)!.id;
  const filtered: number[] = [];
  for (let i = 0; i < 60; i++) {
    const p = pick(sample);
    const by = [{ spaceId: p.space_id, kind: "doc" as const }, { branchId: p.id }, { authorId: author }][i % 3]!;
    await timed(filtered, () => search(db, viewer, pick(["team", "price", "client"]), by));
  }
  all.push(...filtered);
  results["search: common word, by space and kind, branch or author"] = percentiles(filtered);
  results["search: all of the above"] = percentiles(all);

  for (const depth of [1, 2] as const) {
    const ms: number[] = [];
    let pagesFound = 0;
    for (const p of sample.slice(0, 100)) pagesFound += (await timed(ms, () => related(db, viewer, p.id, { depth, limit: 200 })))!.pages.length;
    results[`related: depth ${depth}, limit 200`] = { ...percentiles(ms), meanPages: Math.round(pagesFound / 100) };
  }
  const bl: number[] = [];
  for (const p of sample.slice(0, 100)) await timed(bl, () => backlinks(db, viewer, p.id));
  results["backlinks"] = percentiles(bl);
  const picker: number[] = [];
  for (let i = 0; i < 60; i++) await timed(picker, () => searchPages(db, viewer, pick(sample).title.slice(0, 2 + (i % 6)), { fromSpaceId: sample[0]!.space_id }));
  results["[[ picker"] = percentiles(picker);
  // The graph (§7.4): the whole graph's payload, a page's local graph, a chain between two pages, the map of the space.
  const whole: number[] = [];
  let payload = 0;
  for (let i = 0; i < 5; i++) payload = JSON.stringify(await timed(whole, () => wholeGraph(db, viewer))).length;
  results["graph: the whole graph's payload"] = { ...percentiles(whole), bytes: payload };
  const local: number[] = [];
  for (const p of sample.slice(0, 60)) await timed(local, () => localGraph(db, viewer, p.id, { depth: 2 }));
  results["graph: a local graph, two steps"] = percentiles(local);
  const paths: number[] = [];
  let found = 0;
  for (let i = 0; i < 40; i++) if ((await timed(paths, () => pathBetween(db, viewer, pick(sample).id, pick(sample).id)))?.found) found++;
  results["path_between"] = { ...percentiles(paths), found: `${found} of 40` };
  const maps: number[] = [];
  for (let i = 0; i < 5; i++) await timed(maps, () => graphMap(db, viewer, { spaceId: sample[0]!.space_id }));
  results["space_map: the space"] = percentiles(maps);
  const [{ n }] = (await db.execute(sql`SELECT count(*)::int AS n FROM pages WHERE organisation_id = ${org.id}`)) as unknown as [{ n: number }];
  console.log(JSON.stringify({ organisation: org.id, pages: n, results }, null, 2));
}

const [command, arg] = process.argv.slice(2);
(command === "seed" ? seed(Number(arg ?? 50_000)) : command === "measure" ? measure(arg) : Promise.reject(new Error("usage: search-load.ts seed [pages] | measure [org]")))
  .then(closeDb)
  .catch(async (e) => {
    console.error(e);
    await closeDb();
    process.exit(1);
  });
