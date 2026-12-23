import { and, asc, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { listeningSources, socialAccounts } from "@/lib/db/schema";
import { credentialsOf } from "@/lib/social/accounts";
import { isSocialError, redact } from "@/lib/social/errors";
import type { MastodonCredentials } from "@/lib/social/networks/mastodon.server";
import { fullAcct } from "../identity";
import { capWait, sourceGet, SLOW_DOWN_MS } from "./request";
import { failedCursor, stopsTheRun } from "./window";
import { textOfHtml } from "./text";
import { MASTODON_COPY, SOURCE_REFUSE } from "./words";
import { defineSource } from "./types";
import type { Candidate, Cursor, ReadCtx, TermQuery } from "./types";

/**
 * A post is collected only when its author agreed to be found (`indexable`, or `discoverable` on an older server),
 * never when `noindex`, never a private or direct post, never a boost. The status `uri` is the remote id, the same on
 * every server.
 */

export const SERVERS_MAX = 10;
const PAGE = "40";

interface Account {
  id: string;
  username: string;
  acct: string;
  display_name?: string;
  url?: string;
  indexable?: boolean;
  discoverable?: boolean | null;
  noindex?: boolean;
  followers_count?: number;
}
interface Status {
  id: string;
  uri: string;
  url?: string | null;
  created_at?: string;
  content?: string;
  language?: string | null;
  visibility?: "public" | "unlisted" | "private" | "direct";
  account: Account;
  mentions?: Array<{ acct: string }>;
  tags?: Array<{ name: string }>;
  favourites_count?: number;
  reblogs_count?: number;
  replies_count?: number;
  reblog?: unknown;
}


export function collectable(s: Status): boolean {
  if (s.reblog) return false;
  if (s.visibility === "private" || s.visibility === "direct") return false;
  if (s.account.noindex === true) return false;
  // `indexable` is Mastodon 4.2's; before it, `discoverable` says the author wants to be found.
  if (typeof s.account.indexable === "boolean") return s.account.indexable;
  return s.account.discoverable === true;
}

export function candidateOfStatus(s: Status, host: string): Candidate {
  const body = textOfHtml(s.content);
  const acct = fullAcct(s.account.acct, host);
  return {
    remoteId: s.uri,
    url: s.url ?? s.uri,
    network: "mastodon",
    words: body.text || null,
    lang: s.language ?? null,
    author: { name: s.account.display_name?.trim() || s.account.username, handle: `@${acct}`, url: s.account.url ?? null, key: `mastodon:${acct}` },
    publishedAt: s.created_at ? new Date(s.created_at) : null,
    reach: { favourites: s.favourites_count ?? 0, boosts: s.reblogs_count ?? 0, replies: s.replies_count ?? 0, ...(typeof s.account.followers_count === "number" ? { followers: s.account.followers_count } : {}) },
    links: body.links,
    mentions: (s.mentions ?? []).map((m) => ({ handle: null, acct: fullAcct(m.acct, host) })),
    tags: (s.tags ?? []).map((t) => t.name),
    visibility: s.visibility,
    // Intake's backstop reads the same rule as `collectable`: who did not agree to be found is never kept.
    indexable: s.account.noindex === true ? false : typeof s.account.indexable === "boolean" ? s.account.indexable : s.account.discoverable === true,
  };
}

/** "unknown" for a pasted token whose server did not say its scopes: a search then answers it. */
export async function companyMastodon(ctx: { db: DbOrTx }): Promise<{ host: string; token: string; canSearch: boolean | "unknown" } | null> {
  const [row] = await ctx.db
    .select()
    .from(socialAccounts)
    .where(and(eq(socialAccounts.network, "mastodon"), isNull(socialAccounts.ownerId), eq(socialAccounts.state, "connected"), eq(socialAccounts.route, "direct")))
    .orderBy(asc(socialAccounts.connectedAt), asc(socialAccounts.id))
    .limit(1);
  const creds = row ? credentialsOf<MastodonCredentials & { scopes?: string[] }>(row) : null;
  if (!row?.server || !creds?.token) return null;
  return { host: row.server, token: creds.token, canSearch: creds.scopes ? creds.scopes.includes("read:search") : "unknown" };
}

/** However it is connected (a practice one in the demo), or null. */
export async function companyMastodonAccount(db: DbOrTx): Promise<{ server: string | null; route: string } | null> {
  const [row] = await db
    .select({ server: socialAccounts.server, route: socialAccounts.route })
    .from(socialAccounts)
    .where(and(eq(socialAccounts.network, "mastodon"), isNull(socialAccounts.ownerId), eq(socialAccounts.state, "connected")))
    .orderBy(asc(socialAccounts.connectedAt), asc(socialAccounts.id))
    .limit(1);
  return row ?? null;
}

const newer = (a: string | undefined, b: string): string => {
  if (!a) return b;
  try {
    return BigInt(b) > BigInt(a) ? b : a;
  } catch {
    return b > a ? b : a;
  }
};

export const serversOf = (config: Record<string, unknown>): string[] => (Array.isArray(config.servers) ? config.servers.filter((s): s is string => typeof s === "string") : []);

/** Its host may differ. */
export const domainsOf = (config: Record<string, unknown>): Record<string, string> =>
  config.domains && typeof config.domains === "object" ? (config.domains as Record<string, string>) : {};

/** Kept in the cursors as `host:<host>`: a wait it asked for, or that its search was refused. */
interface HostNote extends Cursor {
  wait?: string;
  noSearch?: boolean;
  canSearch?: boolean;
}

const PAGES = 3;
const FIRST_LOOK_MS = 3 * 86_400_000;

/** At most three pages, the newest last; on a first read (no id) the newest page only. */
async function pageForward(ctx: ReadCtx, base: string, minId: string | undefined, headers: Record<string, string> = {}, pick: (body: unknown) => Status[] = (b) => b as Status[]): Promise<{ statuses: Status[]; highest: string | undefined }> {
  const statuses: Status[] = [];
  let highest = minId;
  for (let n = 0; n < (minId ? PAGES : 1); n++) {
    if (n > 0 && !ctx.call()) break;
    const res = await sourceGet(`${base}${highest ? `&min_id=${encodeURIComponent(highest)}` : ""}`, { now: ctx.now, headers });
    const page = pick(res.json<unknown>());
    statuses.push(...page);
    for (const st of page) highest = newer(highest, st.id);
    if (page.length < Number(PAGE)) break;
  }
  return { statuses, highest };
}

async function searchProblem(db: DbOrTx, cursors?: Record<string, unknown>): Promise<string | null> {
  const company = await companyMastodon({ db });
  if (!company) return MASTODON_COPY.noAccount;
  if (!cursors) {
    const [row] = await db.select({ cursors: listeningSources.cursors }).from(listeningSources).where(eq(listeningSources.id, "mastodon"));
    cursors = row?.cursors;
  }
  const host = cursors?.[`host:${company.host}`] as HostNote | undefined;
  if (host?.noSearch) return MASTODON_COPY.noSearch;
  return company.canSearch === false ? MASTODON_COPY.needsPermission : null;
}

export const mastodon = defineSource({
  id: "mastodon",
  label: "Mastodon",
  covers: "Posts with your hashtags on the Mastodon servers you choose, and, through the company's account, searchable posts on its own server.",
  cannot: "Posts on servers you have not chosen, posts by people who did not agree to be found by search, and anything that is not public.",
  terms: { url: "https://docs.joinmastodon.org/spec/activitypub/", read: "2026-12-04" },
  everyMinutes: 15,
  callsPerRun: 60,
  searches: ["hashtag", "word", "phrase"],
  searchesBack: false,
  replyNetwork: "mastodon",
  editor: "mastodon",
  servers: serversOf,
  setupProblem: (_db, row) => serversOf(row.config).length ? null : SOURCE_REFUSE.server,
  caveat: MASTODON_COPY.otherServers,
  async watches(db, terms) {
    if (!terms.length) return false;
    if (terms.some((term) => term.t === "hashtag")) return true;
    return (await searchProblem(db)) === null;
  },
  async note(db, cursors) {
    if ((await companyMastodonAccount(db))?.route === "fake") return null;
    return searchProblem(db, cursors);
  },
  needs: "setup",
  sendsToAi: true,
  async read(ctx, terms) {
    const servers = serversOf(ctx.config);
    const domains = domainsOf(ctx.config);
    const company = await companyMastodon(ctx);
    const candidates: Candidate[] = [];
    const cursors: Record<string, Cursor> = {};
    const nowIso = ctx.now.toISOString();
    const noteOf = (host: string): HostNote => ({ ...(ctx.cursors[`host:${host}`] as HostNote | undefined), ...(cursors[`host:${host}`] as HostNote | undefined) });
    const waiting = (host: string) => !!noteOf(host).wait && noteOf(host).wait! > nowIso;
    // A host asking to slow down waits alone: each server is its own budget, and the rest of the run goes on.
    const slowed = (host: string, err: unknown) => {
      const until = capWait(isSocialError(err) && err.retryAfter && err.retryAfter > ctx.now ? err.retryAfter : new Date(ctx.now.getTime() + SLOW_DOWN_MS), ctx.now);
      cursors[`host:${host}`] = { ...noteOf(host), wait: until.toISOString() };
    };
    const keep = (statuses: Status[], host: string, firstLook: boolean) => {
      const domain = domains[host] ?? host;
      for (const st of statuses) {
        if (firstLook && st.created_at && Date.parse(st.created_at) < ctx.now.getTime() - FIRST_LOOK_MS) continue;
        if (collectable(st)) candidates.push(candidateOfStatus(st, domain));
      }
    };
    let asked = 0;
    let failed = 0;
    let last: string | null = null;
    for (const q of terms) {
      if (q.term.t === "hashtag") {
        let all = true;
        for (const host of servers) {
          if (waiting(host)) continue;
          if (!ctx.call()) {
            all = false;
            break;
          }
          asked++;
          const key = `${q.key}|${host}`;
          const minId = (ctx.cursors[key] as Cursor | undefined)?.cursor;
          const base = `https://${host}/api/v1/timelines/tag/${encodeURIComponent(q.term.v.replace(/^#/, ""))}?limit=${PAGE}`;
          try {
            let got: Awaited<ReturnType<typeof pageForward>>;
            try {
              got = await pageForward(ctx, base, minId);
            } catch (err) {
              // A server that keeps its hashtag feeds to signed-in readers: the company account reads its own server's.
              const signedInOnly = isSocialError(err) && (err.kind === "auth" || err.kind === "forbidden" || err.kind === "refused");
              if (!signedInOnly || !company || company.host !== host || !ctx.call()) throw err;
              got = await pageForward(ctx, base, minId, { authorization: `Bearer ${company.token}` });
            }
            keep(got.statuses, host, !minId);
            if (got.highest) cursors[key] = { cursor: got.highest };
          } catch (err) {
            if (stopsTheRun(err)) slowed(host, err);
            else {
              failed++;
              last = redact(isSocialError(err) ? err.detail : err);
            }
          }
        }
        // The term itself is stamped once every server was asked, so word searches take their turn by time too.
        if (all) cursors[q.key] = {};
        continue;
      }
      // Only where the company account's token may search and the server has not refused it.
      if (!company || company.canSearch === false || noteOf(company.host).noSearch || waiting(company.host)) continue;
      if (!ctx.call()) break;
      asked++;
      const params = new URLSearchParams({ q: q.term.t === "phrase" ? `"${q.term.v}"` : q.term.v, type: "statuses", limit: PAGE, resolve: "false" });
      try {
        const got = await pageForward(ctx, `https://${company.host}/api/v2/search?${params}`, q.cursor?.cursor, { authorization: `Bearer ${company.token}` }, (b) => (b as { statuses?: Status[] }).statuses ?? []);
        keep(got.statuses, company.host, !q.cursor?.cursor);
        cursors[q.key] = got.highest ? { cursor: got.highest } : {};
        if (company.canSearch === "unknown") cursors[`host:${company.host}`] = { ...noteOf(company.host), canSearch: true };
      } catch (err) {
        if (stopsTheRun(err)) slowed(company.host, err);
        else if (isSocialError(err) && (err.kind === "forbidden" || err.kind === "auth")) {
          // The server refuses this account its search: hashtags are read, and Sources says so.
          cursors[`host:${company.host}`] = { ...noteOf(company.host), noSearch: true };
        } else {
          failed++;
          cursors[q.key] = failedCursor(q.cursor, err, ctx.now);
          last = String(cursors[q.key]!.error);
        }
      }
    }
    return { candidates, cursors, failed: { asked, failed, last } };
  },
  async gone(ctx, remoteIds) {
    const gone = new Set<string>();
    const asked: string[] = [];
    const slowedHosts = new Set<string>();
    for (const uri of remoteIds) {
      // Other fediverse servers' posts are not asked: they lose their words at the keeping period.
      const m = uri.match(/^https:\/\/([^/]+)\/users\/[^/]+\/statuses\/(\d+)$/);
      if (!m) {
        asked.push(uri);
        continue;
      }
      // A server asking to slow down is skipped for the rest of the run; the others are still asked.
      if (slowedHosts.has(m[1]!)) continue;
      if (!ctx.call()) break;
      try {
        await sourceGet(`https://${m[1]}/api/v1/statuses/${m[2]}`, { now: ctx.now });
        asked.push(uri);
      } catch (err) {
        if (stopsTheRun(err)) {
          slowedHosts.add(m[1]!);
          continue;
        }
        if (isSocialError(err) && err.kind === "not_found") gone.add(uri);
        asked.push(uri);
      }
    }
    return { gone, asked };
  },
});

/** It must answer as Mastodon. */
export async function checkServer(host: string, now: Date): Promise<{ host: string; domain: string; title: string; version: string; rules: string[] }> {
  const info = (await sourceGet(`https://${host}/api/v2/instance`, { now })).json<{ domain?: string; title?: string; version?: string }>();
  if (!info.version) throw new Error("It did not answer as a Mastodon server.");
  let rules: string[] = [];
  try {
    rules = (await sourceGet(`https://${host}/api/v1/instance/rules`, { now })).json<Array<{ text?: string }>>().map((r) => r.text ?? "").filter(Boolean);
  } catch {
    // A server without published rules still reads.
  }
  return { host, domain: (info.domain ?? host).toLowerCase(), title: info.title ?? host, version: info.version, rules };
}
