/**
 * Library under load (hardening H17): a new organisation the size of a working install, then a handful of people
 * reading and writing at once through the paths an agent and the screens take, measured.
 *
 *   node --import tsx scripts/load-test.ts [--pages 1600] [--spaces 40] [--readers 6] [--writers 2] [--seconds 60]
 *
 * Needs DATABASE_URL (a disposable local database, `scripts/test-db.sh`: the suite's integration guard refuses a
 * database whose name is not marked test, such as library_test, or that is not on this machine; the organisation it
 * makes is left there), BASE_URL and APP_SECRET (lib/config/env.ts). Prints one row per path:
 * how many, p50, p95, the slowest, and how many answered with an error.
 *
 * - **The install.** Its pages spread over team spaces (whose type lets AI write) and client spaces (whose type lets
 *   AI suggest, so a save there waits for a person), each doc an intro and 3 to 12 sections (Codefox's install: about
 *   1,600 pages in 40 spaces, 13,500 sections), linking [[pages]] of its space and naming others without a link.
 *   Written as the product writes them: pages and versions by insert, each version indexed by `indexDocVersion`.
 *   Some proposals wait before the run starts.
 * - **Vectors**, where the database has pgvector: every page embedded by the product's own pass (`embedPending`)
 *   with the deterministic stand-in model (lib/test/fake-embeddings.ts), served as Admin's gateway on this machine,
 *   so hybrid search and a save's related pages run their real queries. The stand-in answers in about a millisecond:
 *   a real model's time to embed a question is not in these numbers. Without pgvector, both are left out, and it says so.
 * - **The paths.** Readers: read_page, search by words, search by words and meaning (with vectors), list_waiting (each
 *   through the MCP dispatcher, as the gateway's call reaches it, without the audit rail's write), and a space's page
 *   tree as its screen reads it (`spaceTree`). Writers: save_page, a new page (most in a team space, with its link
 *   feedback: links made, mentions not linked, related pages), an update to one of their own, or a proposal in a
 *   client space.
 *
 * At most 8 people at once, 150 seconds, 20,000 pages and 500 spaces, so it never crowds a shared machine.
 */
import { parseArgs } from "node:util";
import { assertIntegrationDatabase } from "@codefox/shared/testing/db-guard.ts";
import postgres from "postgres";

const { values } = parseArgs({
  options: {
    pages: { type: "string", default: "1600" },
    spaces: { type: "string", default: "40" },
    readers: { type: "string", default: "6" },
    writers: { type: "string", default: "2" },
    seconds: { type: "string", default: "60" },
  },
});
const PAGES = Number(values.pages);
const SPACES = Number(values.spaces);
const READERS = Number(values.readers);
const WRITERS = Number(values.writers);
const SECONDS = Number(values.seconds);

function refuseUnsafe(): void {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set: start a disposable database with scripts/test-db.sh.");
  // The suite's own rule for a database a test may fill (packages/shared/src/testing/db-guard.ts): its name marked
  // test, on this machine. A loopback address alone is not enough: a tunnel or a published port looks the same.
  assertIntegrationDatabase({ NODE_ENV: "test", TEST_DATABASE_URL: url });
  if (![PAGES, SPACES, READERS, WRITERS, SECONDS].every((n) => Number.isInteger(n) && n >= 0)) throw new Error("Every number is a whole number.");
  if (SPACES < 2 || SPACES > 500 || PAGES < SPACES || PAGES > 20_000) throw new Error("Between 2 and 500 spaces, and between a page for each and 20,000 pages.");
  if (READERS + WRITERS < 1 || READERS + WRITERS > 8) throw new Error("Between 1 and 8 people at once (readers + writers).");
  if (SECONDS < 5 || SECONDS > 150) throw new Error("Between 5 and 150 seconds.");
}

/** A small seeded generator, so a fixture is the same every time (scripts/search-load.ts'). */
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
const random = rng(20261110);
const pick = <T>(xs: readonly T[]) => xs[Math.floor(random() * xs.length)]!;
const SYLLABLES = "ka lo mi ne ru sa te vo zi pa ber den fal gor hin jut kem lun mor nis pel quor rand sil tov ul ven wex yor zan".split(" ");
const COMMON = "the and of to in for on with that this is are we our by from at as be will can not team plan price client deal quote policy review call scope".split(" ");
const word = () => Array.from({ length: 2 + Math.floor(random() * 2) }, () => pick(SYLLABLES)).join("");
const cap = (w: string) => w[0]!.toUpperCase() + w.slice(1);
const sentence = (extra?: string) => {
  const ws = Array.from({ length: 8 + Math.floor(random() * 12) }, () => (random() < 0.4 ? pick(COMMON) : word()));
  if (extra) ws.splice(Math.floor(random() * ws.length), 0, extra);
  return cap(ws.join(" ")) + ".";
};
const KINDS = ["Notes", "Proposal", "Brief", "Decision", "Call", "Plan", "Review", "Overview"];

function percentiles(ms: number[]) {
  const s = [...ms].sort((a, b) => a - b);
  const at = (q: number) => (s.length ? s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]! : NaN);
  return { n: s.length, p50: at(0.5), p95: at(0.95), max: s.length ? s[s.length - 1]! : NaN };
}

async function main(): Promise<void> {
  refuseUnsafe();
  // Vectors where the database has pgvector (0052 made page_chunks): then the stand-in model, as Admin's gateway.
  const probe = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const [{ ready }] = (await probe`SELECT to_regclass('public.page_chunks') IS NOT NULL AS ready`) as unknown as [{ ready: boolean }];
  await probe.end();
  const { fakeEmbedder, fakeEmbeddingEnv, fakeEmbeddingServer } = await import("@/lib/test/fake-embeddings");
  const gateway = ready ? await fakeEmbeddingServer() : null;
  if (gateway) Object.assign(process.env, fakeEmbeddingEnv(gateway.url));

  const { orgIdForDomain } = await import("@codefox/shared/tenancy/domains.ts");
  const { and, eq, sql } = await import("drizzle-orm");
  const { closeDb, getDb } = await import("@/lib/db/client");
  const { organisations, pages, spaceMembers, spaces, spaceTypes, users, versions } = await import("@/lib/db/schema");
  const { newId } = await import("@/lib/ids");
  const { ensureDefaultSpaceTypes } = await import("@/lib/spaces/types");
  const { indexDocVersion } = await import("@/lib/search/index");
  const { embedPending } = await import("@/lib/search/embed");
  const { spaceTree } = await import("@/lib/pages/overview");
  const { handleMcpMessage } = await import("@/lib/mcp/server");
  const { libraryToolset } = await import("@/lib/mcp/tools");
  const db = getDb();

  const started = Date.now();
  const tag = Math.floor(Date.now() / 1000).toString(36);
  const domain = `load-${tag}.test`;
  const org = orgIdForDomain(domain);
  await db.insert(organisations).values({ id: org, domain, name: "Load test" });
  await ensureDefaultSpaceTypes(db, org);
  const types = new Map((await db.select({ id: spaceTypes.id, key: spaceTypes.key }).from(spaceTypes).where(eq(spaceTypes.organisationId, org))).map((t) => [t.key, t.id]));
  // A team space's type lets AI write; a client space's lets it suggest, so a save there waits for a person.
  await db.update(spaceTypes).set({ agents: "write" }).where(and(eq(spaceTypes.organisationId, org), eq(spaceTypes.key, "team")));
  await db.update(spaceTypes).set({ agents: "suggest" }).where(and(eq(spaceTypes.organisationId, org), eq(spaceTypes.key, "clients")));
  // Person 0 the admin; each reader and writer a member, and one more who files the proposals waiting at the start.
  const people = Array.from({ length: READERS + WRITERS + 2 }, (_, i) => ({ id: newId("usr"), role: i === 0 ? ("admin" as const) : ("member" as const), name: `Person ${i}` }));
  await db.insert(users).values(people.map((p) => ({ id: p.id, organisationId: org, email: `${p.id.toLowerCase()}@${domain}`, name: p.name, role: p.role })));

  const teamCount = Math.max(1, Math.round(SPACES / 4));
  type Space = { id: string; slug: string; team: boolean; titles: string[]; pageIds: string[] };
  const all: Space[] = Array.from({ length: SPACES }, (_, i) => ({ id: newId("spc"), slug: `${i < teamCount ? "team" : "client"}-${String(i).padStart(2, "0")}`, team: i < teamCount, titles: [], pageIds: [] }));
  await db.insert(spaces).values(
    all.map((s) => ({ id: s.id, organisationId: org, kind: "shared" as const, typeId: types.get(s.team ? "team" : "clients")!, slug: s.slug, name: `${cap(word())} ${s.team ? "team" : "Holdings"}`, visibility: "org" as const, createdChannel: "import" as const })),
  );
  await db.insert(spaceMembers).values(all.flatMap((s) => people.map((p, i) => ({ organisationId: org, spaceId: s.id, userId: p.id, spaceRight: i === 0 ? ("manage" as const) : ("edit" as const) }))));

  // Pages: spread over the spaces, a third of each under another page, titled as a short name or a dated document.
  const seeded: Array<{ id: string; space: Space; parentId: string | null; title: string }> = [];
  for (let i = 0; i < PAGES; i++) {
    const space = all[i % SPACES]!;
    let title: string;
    do title = random() < 0.4 ? `${cap(word())} ${cap(word())}` : `${pick(KINDS)} ${cap(word())} ${1 + Math.floor(random() * 99)}`;
    while (space.titles.includes(title));
    const parentId = space.pageIds.length > 3 && random() < 0.33 ? pick(space.pageIds) : null;
    space.titles.push(title);
    space.pageIds.push(newId("pge"));
    seeded.push({ id: space.pageIds.at(-1)!, space, parentId, title });
  }
  for (let at = 0; at < seeded.length; at += 500) {
    await db.insert(pages).values(seeded.slice(at, at + 500).map((p, k) => ({ id: p.id, organisationId: org, spaceId: p.space.id, parentId: p.parentId, sortKey: `a${String(at + k).padStart(6, "0")}`, kind: "doc" as const, title: p.title })));
  }
  const doc = (p: { space: Space; title: string }) => {
    const other = () => pick(p.space.titles.filter((t) => t !== p.title).length ? p.space.titles.filter((t) => t !== p.title) : p.space.titles);
    const blocks = [`# ${p.title}`, [sentence(`[[${other()}]]`), sentence(), sentence(random() < 0.5 ? other() : undefined)].join(" ")];
    const sections = 3 + Math.floor(random() * 10);
    for (let k = 0; k < sections; k++) blocks.push(`## ${cap(word())} ${word()}`, [sentence(random() < 0.4 ? `[[${other()}]]` : undefined), sentence(), sentence(random() < 0.3 ? other() : undefined)].join(" "));
    return blocks.join("\n\n") + "\n";
  };
  for (let at = 0; at < seeded.length; at += 200) {
    const chunk = seeded.slice(at, at + 200);
    await db.transaction(async (tx) => {
      const rows = chunk.map((p) => ({ id: newId("ver"), organisationId: org, pageId: p.id, number: 1, markdown: doc(p), authorIds: [people[1 + Math.floor(random() * (people.length - 1))]!.id], channel: "import" as const }));
      await tx.insert(versions).values(rows);
      for (const r of rows) await indexDocVersion(tx, { id: r.id, organisationId: org, pageId: r.pageId, number: 1, markdown: r.markdown });
    });
  }
  await db.execute(sql`ANALYZE`);
  const seededIn = (Date.now() - started) / 1000;

  let sections = 0;
  if (ready) {
    const embedder = fakeEmbedder();
    for (;;) {
      const pass = await embedPending(db, embedder, { organisationId: org, pages: 200 });
      if (pass.stopped) throw new Error(`embedding stopped: ${pass.stopped}`);
      if (!pass.embedded) break;
    }
    sections = ((await db.execute(sql`SELECT count(*)::int AS n FROM page_chunks WHERE organisation_id = ${org}`)) as unknown as Array<{ n: number }>)[0]!.n;
    await db.execute(sql`ANALYZE page_chunks`);
  }
  const embeddedIn = (Date.now() - started) / 1000 - seededIn;

  const ctxFor = (p: (typeof people)[number], lane: number) => ({
    user: { id: p.id, organisationId: org, role: p.role, kind: "person" as const, name: p.name },
    keyRef: "key_load",
    sessionId: `mcs_load${tag}${lane}`.replace(/[^0-9A-Za-z_]/g, "x"),
  });
  let rpc = 0;
  const tool = async (ctx: ReturnType<typeof ctxFor>, name: string, args: Record<string, unknown>) => {
    const res = await handleMcpMessage({ jsonrpc: "2.0", id: ++rpc, method: "tools/call", params: { name, arguments: args } }, ctx, libraryToolset);
    const result = res!.result as { isError?: boolean; structuredContent?: Record<string, any>; content?: Array<{ text?: string }> };
    if (result.isError) throw new Error(`${name}: ${result.structuredContent?.error ?? result.content?.[0]?.text?.slice(0, 120)}`);
    return result.structuredContent ?? {};
  };
  let key = 0;
  const newKey = () => `load-${tag}-${++key}`;
  const clientSpaces = all.filter((s) => !s.team);
  const teamSpaces = all.filter((s) => s.team);

  // Proposals waiting at the start: a save of a new page in a client space, by someone who reads nothing here.
  const filer = ctxFor(people.at(-1)!, 99);
  for (let i = 0; i < 24; i++) {
    const space = pick(clientSpaces);
    await tool(filer, "save_page", { space: space.slug, title: `Proposed ${cap(word())} ${i}`, markdown: doc({ space, title: `Proposed ${i}` }), base_version: null, idempotency_key: newKey() });
  }

  const timings = new Map<string, number[]>();
  const errors = new Map<string, number>();
  const firstError = new Map<string, string>();
  const feedback = { saves: 0, unlinked: 0, made: 0, updates: 0, updatesRelated: 0 };
  const time = async (name: string, fn: () => Promise<unknown>) => {
    const t = performance.now();
    try {
      await fn();
      timings.set(name, [...(timings.get(name) ?? []), performance.now() - t]);
    } catch (e) {
      errors.set(name, (errors.get(name) ?? 0) + 1);
      if (!firstError.has(name)) firstError.set(name, e instanceof Error ? e.message : String(e));
    }
  };
  const query = () => (random() < 0.5 ? pick(pick(all).titles).split(" ").slice(0, 2).join(" ") : `${pick(COMMON)} ${word().slice(0, 5)}`);
  const until = Date.now() + SECONDS * 1000;

  const reader = async (lane: number) => {
    const person = people[1 + lane]!;
    const ctx = ctxFor(person, lane);
    const viewer = { id: person.id, organisationId: org, role: person.role, kind: "person" as const };
    while (Date.now() < until) {
      const r = random();
      if (r < 0.35) await time("read_page", () => tool(ctx, "read_page", { page_id: pick(seeded).id }));
      else if (r < 0.55) await time("search, words", () => tool(ctx, "search", { query: query(), mode: "keyword" }));
      else if (r < 0.7 && ready) await time("search, words and meaning", () => tool(ctx, "search", { query: query(), mode: "hybrid" }));
      else if (r < 0.85) await time("list_waiting", () => tool(ctx, "list_waiting", {}));
      else await time("space tree (its screen)", () => spaceTree(db, viewer, pick(all).id));
    }
  };
  const writer = async (lane: number) => {
    const person = people[1 + READERS + lane]!;
    const ctx = ctxFor(person, 10 + lane);
    // Its share of the team spaces' seeded pages, each with vectors of its first version, so an update's related pages
    // run their query; no other writer touches them, so a base version is never stale.
    const mine = seeded.filter((p, i) => p.space.team && i % WRITERS === lane).map((p) => ({ ...p, version: 1 }));
    while (Date.now() < until) {
      const r = random();
      if (r < 0.2) {
        const space = pick(clientSpaces);
        await time("save_page, a proposal", () => tool(ctx, "save_page", { space: space.slug, title: `Proposal ${cap(word())} ${key}`, markdown: doc({ space, title: "x" }), base_version: null, idempotency_key: newKey() }));
      } else if (r < 0.4 && mine.length) {
        const page = pick(mine);
        await time("save_page, an update", async () => {
          const out = await tool(ctx, "save_page", { page_id: page.id, markdown: doc(page), base_version: page.version, idempotency_key: newKey() });
          page.version = out.version;
          feedback.updates++;
          if (out.links?.related?.length) feedback.updatesRelated++;
        });
      } else {
        const space = pick(teamSpaces);
        const title = `${pick(KINDS)} ${cap(word())} ${key}`;
        await time("save_page, a new page", async () => {
          const out = await tool(ctx, "save_page", { space: space.slug, title, markdown: doc({ space, title }), base_version: null, idempotency_key: newKey() });
          feedback.saves++;
          feedback.made += out.links?.made?.length ?? 0;
          feedback.unlinked += out.links?.unlinked_mentions?.length ?? 0;
        });
      }
    }
  };
  const ran = Date.now();
  await Promise.all([...Array.from({ length: READERS }, (_, i) => reader(i)), ...Array.from({ length: WRITERS }, (_, i) => writer(i))]);
  const ranFor = (Date.now() - ran) / 1000;

  const fmt = (n: number) => (Number.isNaN(n) ? "-" : n < 100 ? n.toFixed(1) : n.toFixed(0));
  const rows = [...new Set([...timings.keys(), ...errors.keys()])].sort();
  console.log(`\n${PAGES} pages in ${SPACES} spaces (${teamCount} team, ${SPACES - teamCount} client), ${sections ? `${sections} sections with vectors` : "no vectors (no pgvector in this database: hybrid search and related pages left out)"}; seeded in ${seededIn.toFixed(0)}s${ready ? `, embedded in ${embeddedIn.toFixed(0)}s` : ""}.`);
  console.log(`${READERS} readers and ${WRITERS} writers at once for ${ranFor.toFixed(0)}s. Times in milliseconds.\n`);
  console.log("| Path | Calls | p50 | p95 | Slowest | Errors |");
  console.log("|---|---:|---:|---:|---:|---:|");
  for (const name of rows) {
    const p = percentiles(timings.get(name) ?? []);
    console.log(`| ${name} | ${p.n + (errors.get(name) ?? 0)} | ${fmt(p.p50)} | ${fmt(p.p95)} | ${fmt(p.max)} | ${errors.get(name) ?? 0} |`);
  }
  const share = (n: number, of: number) => `${of ? Math.round((100 * n) / of) : 0}%`;
  console.log(`\nLink feedback: ${feedback.saves} new pages, ${(feedback.made / Math.max(1, feedback.saves)).toFixed(1)} links made and ${(feedback.unlinked / Math.max(1, feedback.saves)).toFixed(1)} mentions not linked a save; related pages on ${share(feedback.updatesRelated, feedback.updates)} of ${feedback.updates} updates (a new page has no vectors yet, so none).`);
  for (const [name, message] of firstError) console.log(`First error, ${name}: ${message}`);
  console.log(`Organisation ${org} (${domain}) is left in the database.`);
  await gateway?.close();
  await closeDb();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
