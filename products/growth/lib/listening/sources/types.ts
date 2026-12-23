import type { Db, DbOrTx } from "@/lib/db/client";
import type { StoredTerm, TermKind } from "@/lib/db/schema/listening";

export interface SourceSetup {
  config: Record<string, unknown>;
  credentialBox: string | null;
}

export interface Cursor {
  since?: string;
  cursor?: string;
  /** Kept by the reader, not the source: the least recently read go first. */
  at?: string;
  /** A source's own notes on a term or a feed. */
  [more: string]: unknown;
}

/** `key` is what its cursor is kept under (`listening_sources.cursors`). */
export interface TermQuery {
  key: string;
  term: StoredTerm;
  /** For a source that reads per item (the news). */
  itemIds: readonly string[];
  /** For a source whose search takes them (the news' `-"..."`). */
  ruleOut: readonly string[];
  cursor: Cursor | null;
  /** For a source that asks once per watch item: every term of that item it can search, joined in one query. */
  terms?: readonly StoredTerm[];
}

export interface ReadCtx {
  db: Db;
  now: Date;
  /** What was read so far is kept and the rest carries on next time. */
  deadline: Date;
  /** `listening_sources.config`: Mastodon's servers, Reddit's subreddits. */
  config: Record<string, unknown>;
  /** For a source that keeps cursors of its own rather than one a term (a feed's, `feed:<id>`). */
  cursors: Readonly<Record<string, Cursor>>;
  /** False once `callsPerRun` is spent: stop then. */
  call(): boolean;
}

/**
 * Words are text, never HTML. Identity is the same on every source (`../identity.ts`), so one post heard twice is one
 * row and the company's own words are known wherever they come back.
 */
export interface Candidate {
  remoteId: string;
  url: string;
  /** For a web item: its address's key (`../url-key.ts`), so one story through two sources is one row. */
  urlKey?: string | null;
  title?: string | null;
  words?: string | null;
  lang?: string | null;
  network?: string | null;
  author?: { name?: string | null; handle?: string | null; url?: string | null; key?: string | null } | null;
  /** Not a person. */
  outlet?: string | null;
  publishedAt?: Date | null;
  /** In the source's own names ({ likes: 4 }, { points: 12 }). */
  reach?: Record<string, number> | null;
  /** From the source's own structure. */
  links?: readonly string[];
  /** Its full acct on Mastodon (user@domain), its DID on Bluesky. */
  mentions?: ReadonlyArray<{ handle?: string | null; acct?: string | null; did?: string | null }>;
  tags?: readonly string[];
  /**
   * Intake refuses `!takedown` and `!suspend` always, and `!no-unauthenticated` on what listening heard (a comment on
   * the company's own post still comes in).
   */
  labels?: readonly string[];
  /**
   * Mastodon's `indexable` (or, on an older server, `discoverable`; false when `noindex`). False is never stored by
   * listening (a comment on the company's own post still comes in); null when the network does not say.
   */
  indexable?: boolean | null;
  /** `private` and `direct` are never stored. */
  visibility?: "public" | "unlisted" | "private" | "direct";
  /** In hours, shorter than the company's period (LinkedIn's 48 for words, 24 for the name). */
  keepHours?: number;
  nameHours?: number;
  /**
   * Another key the same author may be forgotten under: read only to refuse what a forgotten author wrote, never
   * stored, so a provider cannot reach another source's rows.
   */
  forgottenAs?: string | null;
  /** For a provider's mention with no words: the watch items it counts for when the matcher finds nothing. */
  forItems?: { ids: readonly string[]; why: string };
}

export interface ReadResult {
  candidates: Candidate[];
  /** A successful final page may also require the reader to wait before its next request. */
  waitUntil?: Date;
  cursors: Record<string, Cursor>;
  /** Runs once the candidates are stored (a feed's validators); never when the store failed. */
  onStored?: () => Promise<void>;
  /** A paid reader should report even a partially failed batch, while retaining matches from successful calls. */
  warnOnPartialFailure?: boolean;
  /** When every query asked failed, the source is failing. */
  failed?: { asked: number; failed: number; last: string | null };
}

export interface ListeningSource {
  id: string;
  label: string;
  /** Drawn word for word on Sources and answered by the tool. */
  covers: string;
  /** One line: what it does not see. */
  cannot: string;
  terms: { url: string; read: string };
  /** `listening_sources.every_minutes` may not go below it. */
  everyMinutes: number;
  /** A run carries on next time from its cursors. */
  callsPerRun: number;
  /** Where a source states a daily ceiling. */
  callsPerDay?: number;
  /** Empty: it reads everything and only the matcher decides (feeds). */
  searches: readonly TermKind[];
  /** "item": one query a watch item, joining its terms. */
  queryBy?: "term" | "item";
  /** At most one request this often: the reader asks one query a run and queues the next, never a sleep. */
  gapMs?: number;
  /** Whether it can answer "the last seven days". */
  searchesBack: boolean;
  needs: "nothing" | "company_account" | "setup";
  /** An editor is optional even when a prerequisite is required. */
  editor?: "mastodon" | "feeds" | "reddit" | "key";
  setupProblem?(db: DbOrTx, row: SourceSetup): string | null | Promise<string | null>;
  showMissingWhenOff?: boolean;
  note?(db: DbOrTx, cursors: Record<string, unknown>): Promise<string | null>;
  caveat?: string;
  servers?(config: Record<string, unknown>): string[];
  failing?(db: DbOrTx): Promise<boolean>;
  /** Override the normal requirement of one searchable term on an active watch item. */
  watches?(db: DbOrTx, terms: StoredTerm[], hasAccounts: boolean): boolean | Promise<boolean>;
  /** Whether its words may be sent to the AI (Reddit: false). */
  sendsToAi: boolean;
  /** Match the post locally but store only a link, its time and which terms matched. */
  linksOnly?: boolean;
  headlineStays?: boolean;
  replyNetwork?: "bluesky" | "mastodon";
  credit?: { words: string; url: string; compact?: string; tryWords?: string };
  inboxLabel?: string;
  coverage?: "story" | "link" | "post";
  materialLocation?: string;
  /** A source's own shorter keeping rule, in hours (Reddit: 48). */
  keepHours?: number;
  /** A run's calls are counted by the caller. */
  read(ctx: ReadCtx, terms: readonly TermQuery[]): Promise<ReadResult>;
  /** At most 20 candidates a term, never stored. */
  tryBack?(ctx: ReadCtx, terms: readonly TermQuery[]): Promise<Candidate[]>;
  /** Which are gone at the source, and which it really asked about, in order: a run cut short asks fewer. */
  gone?(ctx: ReadCtx, remoteIds: readonly string[]): Promise<{ gone: Set<string>; asked: string[] }>;
}

/** Preserve the literal id for the registry while checking every source against the same contract. */
export function defineSource<Id extends string>(source: ListeningSource & { id: Id }): ListeningSource & { id: Id } {
  return source;
}
