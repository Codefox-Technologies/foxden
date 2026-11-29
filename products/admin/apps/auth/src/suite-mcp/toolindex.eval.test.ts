import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SUITE_PRODUCTS } from "./names";
import { gatewayCatalogue, inTree, SOURCES } from "./toolcatalogue.testkit";
import { buildIndex, cachedIndex, searchTools } from "./toolindex";

/**
 * How well `foxden_find_tools` finds the right tool, measured.
 *
 * `toolindex.eval.json` is the eval set: requests in a person's or an agent's own words, each with the tool or tools
 * that answer it, across every product and the hard cases (synonyms, British and American spelling, a product the
 * person does not know by name, the first step of a multi-step job, near-miss siblings). The index runs over the
 * whole suite as one connection reaching every app would list it (`toolcatalogue.testkit.ts`: the committed contracts plus
 * each product's own words), and a hit is any expected tool in the top k.
 *
 * The floors are what the index scored when they were set, rounded down a little: a change that makes search
 * worse fails here, with the misses printed. When a search misses in real use, add the request and its answer to
 * the eval set, then improve the index (or the tool's description) until it passes, never the floor.
 */

/** Set from r@1 0.758, r@3 0.900, r@5 0.946, MRR 0.831 over 240 cases (the index before them: 0.542, 0.733, 0.767, 0.632). */
const FLOOR = { recallAt1: 0.745, recallAt3: 0.885, recallAt5: 0.935, mrr: 0.82 } as const;
/**
 * The public copy leaves Pulse out, and its 27 cases with it, which score above the rest. Over the 262 left the same
 * index scored r@1 0.737, r@3 0.908, r@5 0.954, MRR 0.822, so these are set from that, the same way.
 */
const FLOOR_WITHOUT_PULSE = { recallAt1: 0.725, recallAt3: 0.895, recallAt5: 0.94, mrr: 0.81 } as const;
/** No product may fall far behind the rest, however few cases it has. */
const PRODUCT_RECALL_AT_5 = 0.85;
/** Per query, over the whole index, in CPU time. */
const MAX_MS_PER_QUERY = 5;
/** A first build over the whole suite, in CPU time. */
const MAX_BUILD_MS = 300;
/**
 * A later call's lookup of the built index (`cachedIndex`), as a share of a build measured in the same rounds
 * (a fixed 20 ms failed at 21.3 ms on a busy CI box, with the build at 90.8 ms). On CI the share was
 * 0.10 to 0.27; a lookup that rebuilt would be 1 or more.
 */
const MAX_CACHED_SHARE = 0.5;

interface Case {
  query: string;
  expect: string[];
  kind: string;
}

const read = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8")) as Record<string, unknown>;
const schema = read("./toolindex.eval.schema.json") as {
  properties: { cases: { minItems: number; items: { properties: { kind: { enum: string[] } } } } };
};
const all = (read("./toolindex.eval.json") as { cases: Case[] }).cases;
const kinds = schema.properties.cases.items.properties.kind.enum;

const prefixOf = (name: string) => name.slice(0, name.indexOf("_"));
/** Pulse stays out of the public export, and its cases with it. A case whose answer is the gateway's
 * own tool (no product tree to read, `foxden_*`) stays in the file as a record of the intent and is
 * scored nowhere: the catalogue this runs over is the products'. */
const cases = all.filter((c) => c.expect.every((n) => SOURCES[prefixOf(n)] !== undefined && inTree(prefixOf(n))));

const tools = gatewayCatalogue();
const index = buildIndex(tools);
const listed = new Set(tools.map((t) => t.name));

interface Scored extends Case {
  /** 1-based rank of the best expected tool in the top five, or 0 for a miss. */
  rank: number;
  got: string[];
}

const scored: Scored[] = cases.map((c) => {
  const got = searchTools(index, c.query, { limit: 5 }).map((t) => t.name);
  const at = got.findIndex((n) => c.expect.includes(n));
  return { ...c, rank: at + 1, got };
});

interface Score {
  n: number;
  recallAt1: number;
  recallAt3: number;
  recallAt5: number;
  mrr: number;
}

function score(rows: readonly Scored[]): Score {
  const n = rows.length || 1;
  const within = (k: number) => rows.filter((r) => r.rank > 0 && r.rank <= k).length / n;
  return {
    n: rows.length,
    recallAt1: within(1),
    recallAt3: within(3),
    recallAt5: within(5),
    mrr: rows.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0) / n,
  };
}

const f = (x: number) => x.toFixed(3);
const row = (label: string, s: Score) => `${label.padEnd(10)} ${String(s.n).padStart(4)}  ${f(s.recallAt1)}  ${f(s.recallAt3)}  ${f(s.recallAt5)}  ${f(s.mrr)}`;
const overall = score(scored);
const byProduct = SUITE_PRODUCTS.map((p) => [p.prefix, score(scored.filter((r) => prefixOf(r.expect[0]!) === p.prefix))] as const).filter(
  ([, s]) => s.n > 0,
);
const report = [
  "           cases    r@1    r@3    r@5    MRR",
  row("overall", overall),
  ...byProduct.map(([p, s]) => row(p, s)),
  ...kinds.map((k) => row(`(${k})`, score(scored.filter((r) => r.kind === k)))),
].join("\n");
const misses = scored
  .filter((r) => r.rank !== 1)
  .map((r) => `${r.rank ? `#${r.rank}` : "miss"}  ${JSON.stringify(r.query)} wants ${r.expect.join(" | ")}; got ${r.got.slice(0, 3).join(", ") || "nothing"}`)
  .join("\n");

describe("the eval set", () => {
  it("is well formed: enough cases, known kinds, every expected tool listed on the gateway", () => {
    expect(all.length).toBeGreaterThanOrEqual(schema.properties.cases.minItems);
    for (const c of all) {
      expect(c.query.trim().length, JSON.stringify(c)).toBeGreaterThanOrEqual(3);
      expect(kinds, c.query).toContain(c.kind);
      expect(c.expect.length, c.query).toBeGreaterThan(0);
    }
    const unknown = cases.flatMap((c) => c.expect.filter((n) => !listed.has(n)).map((n) => `${n} (${c.query})`));
    expect(unknown, "expected tools the gateway does not list (renamed, hidden, or a typo)").toEqual([]);
  });

  it("asks something of every product the gateway fronts", () => {
    const asked = new Set(cases.map((c) => prefixOf(c.expect[0]!)));
    for (const p of SUITE_PRODUCTS) if (inTree(p.prefix)) expect(asked, p.prefix).toContain(p.prefix);
  });

  it("asks the same question twice only on purpose", () => {
    const seen = new Set<string>();
    for (const c of all) {
      const q = c.query.toLowerCase();
      expect(seen.has(q), c.query).toBe(false);
      seen.add(q);
    }
  });
});

describe("foxden_find_tools over the eval set", () => {
  it("finds the right tool at least as well as it did when the floors were set", () => {
    console.log(report);
    const floor = inTree("pulse") ? FLOOR : FLOOR_WITHOUT_PULSE;
    const failing = (Object.keys(floor) as Array<keyof typeof floor>).filter((k) => overall[k] < floor[k]);
    expect(failing, `${report}\n\nBelow the floor: ${failing.join(", ")}\n${misses}`).toEqual([]);
  });

  it("leaves no product far behind", () => {
    const behind = byProduct.filter(([, s]) => s.recallAt5 < PRODUCT_RECALL_AT_5).map(([p]) => p);
    expect(behind, `${report}\n${misses}`).toEqual([]);
  });

  it(`answers a query over the whole index in under ${MAX_MS_PER_QUERY} ms, and finds a built index again without building it`, () => {
    // Best of several rounds, in CPU time: the index's own cost, not whatever else shares the machine (a CI runner,
    // other test files in parallel). One averaged round failed under load with nothing in the index changed, and on a
    // busy enough machine so did the clock's best of five; waiting for a core costs no CPU time.
    const rounds = 5;
    const cpuMs = (run: () => void): number => {
      const before = process.cpuUsage();
      run();
      const spent = process.cpuUsage(before);
      return (spent.user + spent.system) / 1000;
    };
    const best = (run: () => void): number => {
      let min = Infinity;
      for (let i = 0; i < rounds; i++) min = Math.min(min, cpuMs(run));
      return min;
    };
    const perQuery = best(() => {
      for (const c of cases) searchTools(index, c.query, { limit: 10 });
    }) / cases.length;
    // Found, not rebuilt: the same listing again, even as new objects, answers with the index already built.
    const built = cachedIndex(tools);
    expect(cachedIndex(tools.map((t) => ({ ...t }))) === built, "the same listing again finds the index already built").toBe(true);
    // And finding it costs a fraction of a build. The two take turns, so whatever slows one round slows both.
    let build = Infinity;
    let cached = Infinity;
    for (let i = 0; i < rounds; i++) {
      build = Math.min(build, cpuMs(() => buildIndex(tools)));
      cached = Math.min(cached, cpuMs(() => cachedIndex(tools)));
    }
    console.log(`${tools.length} tools, CPU time: ${perQuery.toFixed(2)} ms per query, ${build.toFixed(1)} ms to build, ${cached.toFixed(1)} ms from the cache`);
    expect(perQuery, `${perQuery.toFixed(2)} ms per query over ${tools.length} tools`).toBeLessThan(MAX_MS_PER_QUERY);
    expect(build, `${build.toFixed(1)} ms to build over ${tools.length} tools`).toBeLessThan(MAX_BUILD_MS);
    expect(cached / build, `${cached.toFixed(1)} ms to find the built index, ${build.toFixed(1)} ms to build it`).toBeLessThan(MAX_CACHED_SHARE);
    // About two seconds of work, which a busy machine can stretch past the default five on the clock.
  }, 60_000);
});
