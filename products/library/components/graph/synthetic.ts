/**
 * A graph of any size shaped like a company's (design §15.4: a 50,000-page space must stay usable):
 * spaces of uneven size, folders a few deep, most pages linking to a few others in their own space
 * and some across, a handful of hubs that everything cites, typed links, agents' pages, a year of
 * history. Seeded, so a measurement is repeatable. Used by the scale test and the graph lab
 * (`/lab/graph`, served only with LIBRARY_LAB=1); never by a real screen.
 */
import type { GraphPayload, SuitePayload } from "@/lib/graph/payload";

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ["Pricing", "Onboarding", "Security", "Roadmap", "Proposal", "Runbook", "Contract", "Retro", "Brief", "Policy", "Playbook", "Review", "Plan", "Notes", "Guide"];

export function syntheticPayload(n: number, seed = 7): GraphPayload {
  const rand = random(seed);
  const spaceCount = Math.max(3, Math.min(40, Math.round(Math.sqrt(n) / 6)));
  const at = 1_793_000_000;
  const year = 365 * 24 * 3600;
  const spaces = Array.from({ length: spaceCount }, (_, k) => ({
    id: `spc_synthetic${String(k).padStart(6, "0")}`,
    slug: `space-${k}`,
    name: `Space ${k + 1}`,
    kind: k % 7 === 3 ? "mirrored" : "shared",
    colour: null,
    // Two made-up types, a fifth of the spaces in the second: what a payload's types look like (0043).
    slot: k % 5 === 0 ? 2 : 1,
    type: k % 5 === 0 ? "Matters" : "Team spaces",
  }));
  // Uneven spaces: a few large, many small.
  const weights = spaces.map((_, k) => 1 / (k + 1.5));
  const total = weights.reduce((a, b) => a + b, 0);
  const nodes: GraphPayload["nodes"] = { id: [], title: [], space: [], parent: [], kind: [], folder: [], born: [], changed: [], ai: [], aiAt: [], author: [], authors: [], tags: [] };
  const add = (space: number, parent: number, folder: boolean) => {
    const i = nodes.id.length;
    const born = at - Math.floor(rand() * rand() * year);
    nodes.id.push(`pge_syn${String(i).padStart(12, "0")}`);
    nodes.title.push(`${WORDS[Math.floor(rand() * WORDS.length)]} ${i}`);
    nodes.space.push(space);
    nodes.parent.push(parent);
    nodes.kind.push(folder ? 0 : rand() < 0.3 ? 1 : 0);
    nodes.folder.push(folder ? 1 : 0);
    nodes.born.push(born);
    nodes.changed.push(Math.min(at, born + Math.floor(rand() * year * 0.2)));
    const ai = !folder && rand() < 0.04;
    nodes.ai.push(ai ? 1 + Math.floor(rand() * 3) : 0);
    nodes.aiAt.push(ai ? Math.min(at, born + 3600) : 0);
    const author = Math.floor(rand() * 12);
    nodes.author.push(author);
    nodes.authors.push([author]);
    nodes.tags.push(rand() < 0.1 ? [Math.floor(rand() * 6)] : []);
    return i;
  };
  // Depth first, so every parent comes before its pages (the payload's tree order).
  const fill = (space: number, parent: number, budget: number, depth: number) => {
    let left = budget;
    while (left > 0) {
      if (depth < 4 && left > 12 && rand() < 0.18) {
        const f = add(space, parent, true);
        const inside = Math.min(left - 1, 6 + Math.floor(rand() * Math.max(6, left / 4)));
        fill(space, f, inside, depth + 1);
        left -= inside + 1;
      } else {
        add(space, parent, false);
        left--;
      }
    }
  };
  spaces.forEach((_, k) => fill(k, -1, Math.max(1, Math.round((n * weights[k]!) / total)), 0));

  // Links: each page cites a few pages, mostly in its own space, preferring pages already cited.
  const count = nodes.id.length;
  const bySpace = spaces.map(() => [] as number[]);
  for (let i = 0; i < count; i++) if (!nodes.folder[i]) bySpace[nodes.space[i]!]!.push(i);
  const cited: number[] = [];
  const edges: GraphPayload["edges"] = { from: [], to: [], type: [], since: [], weight: [] };
  const seen = new Set<number>();
  for (let i = 0; i < count; i++) {
    if (nodes.folder[i] || rand() < 0.35) continue;
    const out = 1 + Math.floor(rand() * rand() * 6);
    for (let k = 0; k < out; k++) {
      let to: number;
      if (cited.length && rand() < 0.45) to = cited[Math.floor(rand() * cited.length)]!;
      else {
        const pool = rand() < 0.85 ? bySpace[nodes.space[i]!]! : bySpace[Math.floor(rand() * spaces.length)]!;
        if (!pool.length) continue;
        to = pool[Math.floor(rand() * pool.length)]!;
      }
      const key = i * count + to;
      if (to === i || seen.has(key)) continue;
      seen.add(key);
      cited.push(to);
      edges.from.push(i);
      edges.to.push(to);
      edges.type.push(rand() < 0.06 ? Math.floor(rand() * 3) : -1);
      edges.since.push(Math.max(nodes.born[i]!, nodes.born[to]!));
      edges.weight.push(1);
    }
  }
  return {
    at,
    spaces,
    authors: Array.from({ length: 12 }, (_, k) => ({ name: k === 11 ? "Decks agent" : `Person ${k + 1}`, agent: k === 11, imported: false })),
    types: ["supersedes", "decided-in", "owner"],
    tags: ["pricing", "legal", "security", "sales", "ops", "product"],
    nodes,
    edges,
  };
}

/**
 * A suite layer for a synthetic company (phase 4, §7.6): `n` records across Fennec (companies, contacts, deals),
 * Arctic (meetings) and Corsac (documents), most linked from a page or two and a few from hundreds (one deal from
 * 300 pages, the dense record the layout must not let dominate), each link dated after its page was born. Seeded,
 * like the pages. Only the lab draws it.
 */
export function syntheticSuite(graph: GraphPayload, n: number, seed = 11): SuitePayload {
  const rand = random(seed);
  const products = [
    { app: "fennec" as const, name: "Fennec", mark: "Fe", share: 0.6, types: ["company", "contact", "deal"], prefix: { company: "cmp_", contact: "cnt_", deal: "dl_" } as Record<string, string>, origin: "https://crm.example.test" },
    { app: "recall" as const, name: "Arctic", mark: "Ar", share: 0.2, types: ["meeting"], prefix: { meeting: "m_" } as Record<string, string>, origin: "https://meet.example.test" },
    { app: "corsac" as const, name: "Corsac", mark: "Co", share: 0.2, types: ["document"], prefix: { document: "doc_" } as Record<string, string>, origin: "https://sign.example.test" },
  ];
  const out: SuitePayload = {
    apps: products.map((p) => ({ app: p.app, name: p.name, mark: p.mark, answered: true })),
    types: ["about", "decided-in"],
    pages: [],
    records: { key: [], app: [], type: [], title: [], detail: [], url: [], state: [] },
    links: { page: [], record: [], type: [], since: [], weight: [] },
  };
  const docs: number[] = [];
  for (let i = 0; i < graph.nodes.id.length; i++) if (!graph.nodes.folder[i]) docs.push(i);
  if (!docs.length) return out;
  const pageIndex = new Map<number, number>();
  for (let k = 0; k < n; k++) {
    const a = k < n * 0.6 ? 0 : k < n * 0.8 ? 1 : 2;
    const p = products[a]!;
    const type = p.types[k % p.types.length]!;
    const id = type === "meeting" ? `m_${k.toString(36).padStart(12, "0")}` : `${p.prefix[type]}syn${String(k).padStart(8, "0")}`;
    out.records.key.push(`${p.app}:${type}/${id}`);
    out.records.app.push(a);
    out.records.type.push(type);
    out.records.title.push(`${WORDS[Math.floor(rand() * WORDS.length)]} ${type} ${k}`);
    out.records.detail.push(rand() < 0.5 ? null : "Synthetic");
    out.records.url.push(`${p.origin}/${type}s/${id}`);
    out.records.state.push(a === 2 ? "completed" : null);
    const links = k === 0 ? 300 : rand() < 0.02 ? 20 + Math.floor(rand() * 80) : 1 + Math.floor(rand() * rand() * 4);
    const seen = new Set<number>();
    for (let j = 0; j < links; j++) {
      const page = docs[Math.floor(rand() * docs.length)]!;
      if (seen.has(page)) continue;
      seen.add(page);
      let at = pageIndex.get(page);
      if (at === undefined) {
        at = out.pages.push(graph.nodes.id[page]!) - 1;
        pageIndex.set(page, at);
      }
      out.links.page.push(at);
      out.links.record.push(k);
      out.links.type.push(rand() < 0.05 ? Math.floor(rand() * 2) : -1);
      out.links.since.push(Math.min(graph.at, graph.nodes.born[page]! + Math.floor(rand() * 3600 * 24 * 30)));
      out.links.weight.push(1);
    }
  }
  return out;
}
