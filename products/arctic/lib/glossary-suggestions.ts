import "server-only";
import { randomUUID } from "node:crypto";
import { getDb } from "./db";
import {
  SUGGESTION_CATEGORIES,
  type GlossarySuggestion,
  type SuggestionCategory,
  type SuggestionChange,
  type SuggestionStatus,
} from "./glossary-learn";

/**
 * The stored half of glossary learning (lib/schema.pg.sql: org_glossary_sightings,
 * org_glossary_suggestions, glossary_scans). With no DATABASE_URL, process
 * Maps stand in, like lib/glossary-store.ts.
 */

export interface TermStats {
  /** Distinct meetings the term (or a form of it) was said in. */
  meetings: number;
  hits: number;
  lastSeenAt: string | null;
}

export interface Sighting {
  meetingId: string;
  hits: number;
  seenAt: string;
}

type ScanState = "queued" | "running" | "done" | "failed";

interface Mem {
  sightings: Map<string, Sighting & { orgId: string; termKey: string }>;
  suggestions: Map<string, GlossarySuggestion & { orgId: string }>;
  scans: Map<string, { orgId: string; state: ScanState; ai: boolean; proposed: number; error: string | null; updatedAt: string }>;
}
const globalForMem = globalThis as unknown as { __arcticGlossaryLearn?: Mem };
const mem: Mem = (globalForMem.__arcticGlossaryLearn ??= {
  sightings: new Map(),
  suggestions: new Map(),
  scans: new Map(),
});

const now = () => new Date().toISOString();
const key = (s: string) => s.toLowerCase();
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Replace one meeting's sightings for these term keys (a re-scan rewrites, never adds). */
export async function recordSightings(
  orgId: string,
  meetingId: string,
  seenAt: string,
  hits: Map<string, number>,
): Promise<void> {
  const rows = [...hits].filter(([, n]) => n > 0).map(([termKey, n]) => ({ termKey: key(termKey), hits: n }));
  const db = getDb();
  if (!db) {
    for (const r of rows) {
      mem.sightings.set(`${orgId}\u0000${r.termKey}\u0000${meetingId}`, {
        orgId,
        termKey: r.termKey,
        meetingId,
        hits: r.hits,
        seenAt,
      });
    }
    return;
  }
  if (!rows.length) return;
  await db`
    insert into org_glossary_sightings ${db(
      rows.map((r) => ({ org_id: orgId, term_key: r.termKey, meeting_id: meetingId, hits: r.hits, seen_at: seenAt })),
    )}
    on conflict (org_id, term_key, meeting_id)
    do update set hits = excluded.hits, seen_at = excluded.seen_at`;
}

/**
 * Stats per name, keyed by the name a caller asked for. Each item names every
 * form it goes by (`names[0]` its key): an entry's sightings are the sum of
 * its term's and its forms', so two spellings merged into one entry keep the
 * history both had.
 */
export async function statsFor(
  orgId: string,
  items: ReadonlyArray<{ term: string; soundsLike: string[] }>,
): Promise<Map<string, TermStats>> {
  const nameKeys: string[] = [];
  const ownerKeys: string[] = [];
  // One (name, owner) pair once: a variants suggestion shares its entry's key.
  const pairs = new Set<string>();
  for (const it of items) {
    for (const n of new Set([it.term, ...it.soundsLike].map(key))) {
      const pair = `${n}\u0000${key(it.term)}`;
      if (pairs.has(pair)) continue;
      pairs.add(pair);
      nameKeys.push(n);
      ownerKeys.push(key(it.term));
    }
  }
  const out = new Map<string, TermStats>();
  if (!items.length) return out;
  const db = getDb();
  if (!db) {
    const ownersOf = new Map<string, string[]>();
    nameKeys.forEach((n, i) => ownersOf.set(n, [...(ownersOf.get(n) ?? []), ownerKeys[i]]));
    const acc = new Map<string, { meetings: Set<string>; hits: number; last: string | null }>();
    for (const s of mem.sightings.values()) {
      if (s.orgId !== orgId) continue;
      for (const owner of ownersOf.get(s.termKey) ?? []) {
        const a = acc.get(owner) ?? { meetings: new Set(), hits: 0, last: null };
        a.meetings.add(s.meetingId);
        a.hits += s.hits;
        if (!a.last || s.seenAt > a.last) a.last = s.seenAt;
        acc.set(owner, a);
      }
    }
    for (const [k, a] of acc) out.set(k, { meetings: a.meetings.size, hits: a.hits, lastSeenAt: a.last });
    return out;
  }
  const rows = await db<{ owner: string; meetings: number; hits: number; last_seen: string | null }[]>`
    select m.owner, count(distinct s.meeting_id)::int as meetings,
           coalesce(sum(s.hits), 0)::int as hits, max(s.seen_at) as last_seen
      from org_glossary_sightings s
      join unnest(${nameKeys}::text[], ${ownerKeys}::text[]) as m(name_key, owner)
        on m.name_key = s.term_key
     where s.org_id = ${orgId}
     group by m.owner`;
  for (const r of rows) out.set(r.owner, { meetings: r.meetings, hits: r.hits, lastSeenAt: r.last_seen });
  return out;
}

/** The meetings one term (any of its forms) was said in, newest first. */
export async function sightingsFor(
  orgId: string,
  names: string[],
  limit = 50,
): Promise<Sighting[]> {
  const keys = [...new Set(names.map(key))];
  const db = getDb();
  let rows: Sighting[];
  if (!db) {
    rows = [...mem.sightings.values()]
      .filter((s) => s.orgId === orgId && keys.includes(s.termKey))
      .map(({ meetingId, hits, seenAt }) => ({ meetingId, hits, seenAt }));
  } else {
    rows = (
      await db<{ meeting_id: string; hits: number; seen_at: string }[]>`
        select meeting_id, hits, seen_at from org_glossary_sightings
         where org_id = ${orgId} and term_key = any(${keys}::text[])`
    ).map((r) => ({ meetingId: r.meeting_id, hits: r.hits, seenAt: r.seen_at }));
  }
  // One meeting can hold sightings under two keys (before a merge): one line each.
  const byMeeting = new Map<string, Sighting>();
  for (const r of rows) {
    const had = byMeeting.get(r.meetingId);
    byMeeting.set(r.meetingId, had ? { ...had, hits: had.hits + r.hits } : r);
  }
  return [...byMeeting.values()].sort((a, b) => b.seenAt.localeCompare(a.seenAt)).slice(0, limit);
}

interface SuggestionRow {
  id: string;
  term: string;
  kind: string;
  category: string | null;
  sounds_like: unknown;
  note: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

function fromRow(r: SuggestionRow): GlossarySuggestion {
  return {
    id: r.id,
    term: r.term,
    kind: r.kind === "variants" ? "variants" : "new",
    category: SUGGESTION_CATEGORIES.includes(r.category as SuggestionCategory) ? (r.category as SuggestionCategory) : null,
    soundsLike: strings(r.sounds_like),
    note: r.note,
    status: (["pending", "accepted", "dismissed"].includes(r.status) ? r.status : "pending") as SuggestionStatus,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const strip = ({ orgId: _o, ...s }: GlossarySuggestion & { orgId: string }): GlossarySuggestion => s;

/** Every suggestion the org has (decided ones too), newest first. */
export async function listSuggestions(orgId: string): Promise<GlossarySuggestion[]> {
  const db = getDb();
  if (!db) {
    return [...mem.suggestions.values()]
      .filter((s) => s.orgId === orgId)
      .map(strip)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  const rows = await db<SuggestionRow[]>`
    select id, term, kind, category, sounds_like, note, status, created_at, updated_at
      from org_glossary_suggestions where org_id = ${orgId}
     order by updated_at desc`;
  return rows.map(fromRow);
}

export async function getSuggestion(orgId: string, id: string): Promise<GlossarySuggestion | null> {
  const db = getDb();
  if (!db) {
    const s = mem.suggestions.get(id);
    return s && s.orgId === orgId ? strip(s) : null;
  }
  const [row] = await db<SuggestionRow[]>`
    select id, term, kind, category, sounds_like, note, status, created_at, updated_at
      from org_glossary_suggestions where org_id = ${orgId} and id = ${id}`;
  return row ? fromRow(row) : null;
}

/**
 * Apply a scan's queue changes. Returns the term keys the changes touched,
 * each with the hits the meeting had for it, so the caller records them as
 * sightings. A create that races another scan to the same term becomes a no-op.
 */
export async function applyChanges(orgId: string, changes: SuggestionChange[]): Promise<Map<string, number>> {
  const touched = new Map<string, number>();
  const at = now();
  const db = getDb();
  for (const c of changes) {
    if (c.op === "create") {
      const s = c.suggestion;
      const id = `gls_${randomUUID()}`;
      if (!db) {
        const clash = [...mem.suggestions.values()].some((x) => x.orgId === orgId && key(x.term) === key(s.term));
        if (clash) continue;
        mem.suggestions.set(id, { ...s, id, orgId, status: "pending", createdAt: at, updatedAt: at });
      } else {
        await db`
          insert into org_glossary_suggestions
            (id, org_id, term, kind, category, sounds_like, note, status, created_at, updated_at)
          values (${id}, ${orgId}, ${s.term}, ${s.kind}, ${s.category}, ${db.json(s.soundsLike)},
                  ${s.note}, 'pending', ${at}, ${at})
          on conflict do nothing`;
      }
      // A variants suggestion's key is its entry's, which the scan already counted.
      if (s.kind === "new") touched.set(key(s.term), c.hits);
    } else {
      if (!db) {
        const s = mem.suggestions.get(c.id);
        if (!s || s.orgId !== orgId || s.status !== "pending") continue;
        s.soundsLike = c.soundsLike;
        if (c.note && !s.note) s.note = c.note;
        s.updatedAt = at;
        if (s.kind === "new") touched.set(key(s.term), c.hits);
      } else {
        const [row] = await db<{ term: string; kind: string }[]>`
          update org_glossary_suggestions
             set sounds_like = ${db.json(c.soundsLike)}, note = coalesce(note, ${c.note}), updated_at = ${at}
           where org_id = ${orgId} and id = ${c.id} and status = 'pending'
          returning term, kind`;
        if (row?.kind === "new") touched.set(key(row.term), c.hits);
      }
    }
  }
  return touched;
}

/**
 * Record a decision. A `variants` suggestion accepted is deleted rather than
 * kept, so a later meeting can still propose more forms for that entry; every
 * other decision stays, so the same term is never proposed twice.
 */
export async function decideSuggestion(
  orgId: string,
  s: GlossarySuggestion,
  status: SuggestionStatus,
  by: string,
): Promise<void> {
  const at = now();
  const drop = status === "accepted" && s.kind === "variants";
  const db = getDb();
  if (!db) {
    const row = mem.suggestions.get(s.id);
    if (!row || row.orgId !== orgId) return;
    if (drop) mem.suggestions.delete(s.id);
    else Object.assign(row, { status, updatedAt: at });
    return;
  }
  if (drop) {
    await db`delete from org_glossary_suggestions where org_id = ${orgId} and id = ${s.id}`;
    return;
  }
  await db`
    update org_glossary_suggestions
       set status = ${status}, updated_at = ${at},
           decided_at = ${status === "pending" ? null : at}, decided_by = ${status === "pending" ? null : by}
     where org_id = ${orgId} and id = ${s.id}`;
}

/**
 * Claim a meeting for scanning. True when this call queued it; false when it
 * is already queued, running or done (once per meeting). `force` re-queues a
 * finished or failed one.
 */
export async function claimScan(meetingId: string, orgId: string, force = false): Promise<boolean> {
  const db = getDb();
  if (!db) {
    const had = mem.scans.get(meetingId);
    if (had && !(force && (had.state === "done" || had.state === "failed"))) return false;
    mem.scans.set(meetingId, { orgId, state: "queued", ai: false, proposed: 0, error: null, updatedAt: now() });
    return true;
  }
  const rows = force
    ? await db`
        insert into glossary_scans (meeting_id, org_id, state, updated_at)
        values (${meetingId}, ${orgId}, 'queued', ${now()})
        on conflict (meeting_id) do update set state = 'queued', error = null, updated_at = excluded.updated_at
         where glossary_scans.state in ('done', 'failed')
        returning meeting_id`
    : await db`
        insert into glossary_scans (meeting_id, org_id, state, updated_at)
        values (${meetingId}, ${orgId}, 'queued', ${now()})
        on conflict (meeting_id) do nothing
        returning meeting_id`;
  return rows.length > 0;
}

export async function setScanState(
  meetingId: string,
  state: ScanState,
  extra: { ai?: boolean; proposed?: number; error?: string | null } = {},
): Promise<void> {
  const db = getDb();
  if (!db) {
    const s = mem.scans.get(meetingId);
    if (s) Object.assign(s, { state, updatedAt: now() }, extra);
    return;
  }
  await db`
    update glossary_scans
       set state = ${state}, ai = coalesce(${extra.ai ?? null}, ai),
           proposed = coalesce(${extra.proposed ?? null}, proposed),
           error = ${extra.error ?? null}, updated_at = ${now()}
     where meeting_id = ${meetingId}`;
}

/** Meetings a previous process left queued or running. */
export async function pendingScanIds(): Promise<string[]> {
  const db = getDb();
  if (!db) return [...mem.scans].filter(([, s]) => s.state === "queued" || s.state === "running").map(([id]) => id);
  const rows = await db<{ meeting_id: string }[]>`
    select meeting_id from glossary_scans where state in ('queued', 'running') order by updated_at`;
  return rows.map((r) => r.meeting_id);
}

/** Which of these meetings were already scanned (any state). */
export async function scannedAmong(meetingIds: string[]): Promise<Set<string>> {
  if (!meetingIds.length) return new Set();
  const db = getDb();
  if (!db) return new Set(meetingIds.filter((id) => mem.scans.has(id)));
  const rows = await db<{ meeting_id: string }[]>`
    select meeting_id from glossary_scans where meeting_id = any(${meetingIds}::text[])`;
  return new Set(rows.map((r) => r.meeting_id));
}

/** How many meetings are waiting for (or in) a scan, for the page's "Learning…" line. */
export async function scansInFlight(orgId: string): Promise<number> {
  const db = getDb();
  if (!db) return [...mem.scans.values()].filter((s) => s.orgId === orgId && (s.state === "queued" || s.state === "running")).length;
  const [row] = await db<{ n: number }[]>`
    select count(*)::int as n from glossary_scans where org_id = ${orgId} and state in ('queued', 'running')`;
  return row?.n ?? 0;
}

/** Test seam: the in-memory store, emptied. */
export function __resetGlossaryLearnMem(): void {
  mem.sightings.clear();
  mem.suggestions.clear();
  mem.scans.clear();
}
