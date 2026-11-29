/**
 * What the graph's endpoints send (design §7.4), shared by the server that builds it
 * (`lib/graph/query.ts`) and the screens that draw it (`components/graph/`). Nothing here imports the
 * database, so a client component can import it.
 *
 * The whole graph travels as columns, not as objects: at 50,000 pages (§15.4) an object per page
 * repeats its eleven keys fifty thousand times, and columns of numbers compress to a fraction of
 * that. Every index in a column points into another column of the same payload (`space` into
 * `spaces`, `parent` into the nodes themselves, -1 for none).
 *
 * Everything in it is something the reader may see (§7.5): every node is a live page in a space they
 * can open, and every edge joins two of them, so no count, cluster or label drawn from it can name a
 * page they cannot.
 */
import type { SuiteGraphApp } from "@codefox/shared/contracts/suite-graph.ts";

export const KIND_CODES = ["doc", "file", "artifact"] as const;
export type NodeKind = (typeof KIND_CODES)[number];

export interface GraphSpace {
  id: string;
  slug: string;
  name: string;
  /** The word pre-0043 readers knew it by (`legacyKindOf`): personal, mirrored, its type's legacy kind, else its type's key. */
  kind: string;
  /** Its manager's choice of colour (`spaces.graph_colour`): 1 to 3, 0 none, null by its kind. */
  colour: number | null;
  /** Its type's graph slot (`space_types.graph_slot`, 0043): 1 to 3, 0 none; null for a personal or mirrored space. */
  slot?: number | null;
  /** Its type's plural (0043), which names its shape in the legend; null for a personal space. */
  type?: string | null;
}

export interface GraphAuthor {
  name: string;
  /** An agent identity (`users.kind = 'agent'`). */
  agent: boolean;
  /** A git author with no account here, named as the import found them (Appendix A.3). */
  imported: boolean;
}

export interface GraphPayload {
  /** When the server read it, seconds since the epoch: the end of the time control. */
  at: number;
  spaces: GraphSpace[];
  authors: GraphAuthor[];
  /** Typed links' names (their frontmatter properties), indexed by `edges.type`. */
  types: string[];
  tags: string[];
  nodes: {
    id: string[];
    title: string[];
    space: number[];
    /** The parent page's index, or -1 at a space's top level. */
    parent: number[];
    /** Index into `KIND_CODES`. */
    kind: number[];
    /** 1 for a folder (`isFolder`, §7.1): what the graph clusters by, drawn as a dot only when linked. */
    folder: number[];
    /** Its first version's time (an import's is its commit's or file's), seconds since the epoch. */
    born: number[];
    /** Its newest version's time. */
    changed: number[];
    /** How many of its versions an AI wrote (channel `mcp`, §8.3). */
    ai: number[];
    /** When an AI first wrote a version of it, or 0. */
    aiAt: number[];
    /** Who wrote its newest version (index into `authors`), or -1. */
    author: number[];
    /** Everyone who wrote a version of it. */
    authors: number[][];
    tags: number[][];
    /** The doc a file is a rendition of (H8, lib/pages/renditions.ts), as an index, or -1: the doc carries it, so it is never unlinked. Absent from a payload before it. */
    rendition?: number[];
  };
  edges: {
    /** The page the link is written in. */
    from: number[];
    to: number[];
    /** Index into `types`, or -1 for a plain link. */
    type: number[];
    /** When the link first appeared, seconds since the epoch (0018's `links.since`). */
    since: number[];
    /** How many links the page makes to the other with this type. */
    weight: number[];
  };
}

/** One page's neighbourhood for its local graph and for a node's hover card, every link with why. */
export interface LocalGraphPayload {
  /** The page asked about, first in `nodes`. */
  root: string;
  depth: 1 | 2;
  spaces: GraphSpace[];
  nodes: Array<{
    id: string;
    title: string;
    space: number;
    kind: NodeKind;
    /** 0 for the root, else its steps from it. */
    depth: 0 | 1 | 2;
    /** Its links either way among every page the reader can open, so a hub reads as one here too. */
    degree: number;
    ai: number;
  }>;
  edges: Array<{
    from: string;
    to: string;
    type: string | null;
    /** The sentence the link sits in (a typed link: its frontmatter line). */
    context: string;
    heading: string | null;
  }>;
  /** More pages were around it than one panel shows: the best connected were kept. */
  truncated: boolean;
}

/**
 * The suite on the graph (phase 4, design §7.6): the Fennec, Arctic and Corsac records linked from pages the
 * reader can open, each one the product said, at the moment it was asked, that this reader may see. It comes in
 * its own request after the graph's payload (`/api/graph/suite`), so the graph's 50,000-page budget is untouched,
 * and in columns, as the graph's does. A record the reader may not see is not in it in any form: no title, no
 * count, no thread; nor is a link from a page they cannot open.
 */
export interface SuitePayload {
  /** The products whose links are live for this organisation, in the suite's order; `answered` false when it was asked and said nothing in time. */
  apps: Array<{ app: SuiteGraphApp; name: string; mark: string; answered: boolean }>;
  /** Typed links' names, indexed by `links.type`. */
  types: string[];
  /** The pages links are written in, by id: every one a live page the reader can open. */
  pages: string[];
  records: {
    /** `recordKey`: `fennec:deal/dl_…`, by app id. */
    key: string[];
    /** Index into `apps`. */
    app: number[];
    type: string[];
    /** The record's own title, as the product shows it. */
    title: string[];
    detail: Array<string | null>;
    /** The record on the product's origin. */
    url: string[];
    state: Array<string | null>;
  };
  links: {
    /** Index into `pages`. */
    page: number[];
    /** Index into `records`. */
    record: number[];
    /** Index into `types`, or -1 for a plain link. */
    type: number[];
    /** When the link first appeared, seconds since the epoch. */
    since: number[];
    /** How many links the page makes to the record with this type. */
    weight: number[];
  };
}
