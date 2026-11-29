import { sql } from "drizzle-orm";
import { bodyForModel } from "@/lib/ai/withheld";
import type { Database } from "@/lib/db/client";
import type { StaffUser } from "@/lib/auth/types";
import { AppError } from "@/lib/errors";
import { requireKnowledgeInbox } from "./service";
import { STOPWORDS } from "./stopwords";
import { requireLiveActor } from "@/lib/domain/access";
import type { KnowledgeAudience, KnowledgeEvidence, KnowledgePassage } from "./types";

const snapshot = { isolationLevel: "repeatable read", accessMode: "read only" } as const;

export function searchTerms(query: string): string[] {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  // A lone letter is what a possessive or contraction leaves ("library's"); a lone digit is a value.
  return [...new Set(words.filter((word) => !STOPWORDS.has(word) && (word.length > 1 || /\d/.test(word))))].slice(0, 20);
}

// One quoted tsquery operand per term. The stored vector is the unstemmed
// 'simple' configuration, so a term of three or more characters also matches
// the words it begins ("register" reaches "registration"); shorter terms match
// exactly. Terms hold no operator characters; the quoting is belt and braces.
export function searchLexemes(terms: string[]): string[] {
  return terms.map((term) => {
    const quoted = `"${term.replace(/[\\"]/g, "\\$&")}"`;
    return term.length >= 3 ? `${quoted}:*` : quoted;
  });
}

export async function retrieveKnowledge(db: Database, actor: StaffUser, input: { inboxId: string; query: string; audience: KnowledgeAudience }): Promise<{ evidence: KnowledgeEvidence[]; knowledgeRevision: number }> {
  if (!input.query.trim() || input.query.length > 200 || !["external", "internal"].includes(input.audience)) {
    throw new AppError("invalid_knowledge", 400, "Use a query of 1–200 characters and choose an audience.");
  }
  const terms = searchTerms(input.query);
  // Only alphanumeric terms reach the bound tsquery value; input operators have
  // no meaning. Evidence and revision use one repeatable snapshot.
  return db.transaction(async (tx) => {
    await requireKnowledgeInbox(tx, actor, input.inboxId);
    const inbox = await tx.execute(sql`select knowledge_revision from inboxes where id = ${input.inboxId} limit 1`);
    const knowledgeRevision = Number(inbox[0].knowledge_revision);
    if (!terms.length) return { evidence: [], knowledgeRevision };
    return { evidence: await search(tx, input.inboxId, terms, input.audience), knowledgeRevision };
  }, snapshot);
}

// A short follow-up ("yes", "undergraduate program yes") holds too few terms
// to retrieve on its own, so under four terms the query reaches back to the
// visitor's previous message and the agent's last message (often its
// clarifying question). Those older words only widen what may match: chunks
// rank by the latest message's own terms first (see search), so an earlier
// answer's vocabulary cannot crowd out a new question's evidence. Messages
// arrive newest first; the combined query joins latest first, capped like any
// other query, with the visitor's earlier words ahead of the agent's.
export function agentFollowUpQuery(messages: Array<{ kind: string; body: string; agent_authored: boolean }>): { primary: string; combined: string } | null {
  const parts = followUpParts(messages);
  if (!parts) return null;
  const latest = parts.latest.body.slice(0, 200);
  if (searchTerms(latest).length >= 4) return { primary: latest, combined: latest };
  return { primary: latest, combined: [latest, parts.previousIncoming?.body, parts.agentTurn?.body].filter((part) => part).join(" ").slice(0, 200) };
}

// The messages an agent query can be built from: the visitor's latest, and the
// visitor's previous message and the agent's last one that a short follow-up
// reaches back to. The worker rewrites exactly these when they are plausibly
// not in the knowledge language.
export function followUpParts<T extends { kind: string; agent_authored: boolean }>(messages: T[]): { latest: T; previousIncoming?: T; agentTurn?: T } | null {
  const latestIndex = messages.findIndex((m) => m.kind === "incoming");
  if (latestIndex === -1) return null;
  const older = messages.slice(latestIndex + 1);
  return { latest: messages[latestIndex]!, previousIncoming: older.find((m) => m.kind === "incoming"), agentTurn: older.find((m) => m.kind === "outgoing" && m.agent_authored) };
}

export type AgentQueryMessage = { id: string; kind: string; body: string; agent_authored: boolean };

// A conversation's recent public messages, newest first: what an agent query is built from.
export async function agentQueryMessages(tx: Database, conversationId: string): Promise<AgentQueryMessage[]> {
  return await tx.execute(sql`
    select id, kind, ${bodyForModel} as body, agent_authored from messages where conversation_id = ${conversationId}
    and kind in ('incoming', 'outgoing') order by created_at desc, id desc limit 12
  `) as unknown as AgentQueryMessage[];
}

// The agent has no user. It may read only what any visitor may be told: current external publications.
// `rewritten` maps a message ID to its words in the knowledge language (the
// worker's query rewrite); the query is built from those words instead.
export async function retrieveKnowledgeForAgent(db: Database, input: { inboxId: string; query?: string; conversationId?: string; rewritten?: ReadonlyMap<string, string> }): Promise<{ evidence: KnowledgeEvidence[]; knowledgeRevision: number }> {
  return db.transaction(async (tx) => {
    const inbox = await tx.execute(sql`select knowledge_revision from inboxes where id = ${input.inboxId} limit 1`);
    if (!inbox[0]) throw new AppError("resource_not_found", 404, "Not found.");
    const knowledgeRevision = Number(inbox[0].knowledge_revision);
    let query = input.query ?? "";
    let primary: string | undefined;
    if (input.conversationId) {
      // Messages and evidence come from the one snapshot, so the query a
      // follow-up builds is the conversation the evidence answers.
      const messages = await agentQueryMessages(tx, input.conversationId);
      const rewritten = input.rewritten;
      const followUp = agentFollowUpQuery(rewritten ? messages.map((m) => rewritten.has(m.id) ? { ...m, body: rewritten.get(m.id)! } : m) : messages);
      query = followUp?.combined ?? "";
      primary = followUp?.primary;
    }
    const terms = searchTerms(query.slice(0, 200));
    if (!terms.length) return { evidence: [], knowledgeRevision };
    const primaryTerms = primary === undefined ? undefined : searchTerms(primary);
    return { evidence: await search(tx, input.inboxId, terms, "external", primaryTerms), knowledgeRevision };
  }, snapshot);
}

// primaryTerms, when given, rank first: a follow-up matches on its combined
// query but orders by what the visitor just asked. Without them (staff
// retrieval, a query given directly) the ordering is the terms' own.
async function search(tx: Database, inboxId: string, terms: string[], audience: KnowledgeAudience, primaryTerms?: string[]): Promise<KnowledgeEvidence[]> {
  const lexemes = searchLexemes(terms);
  const primaryLexemes = primaryTerms === undefined ? lexemes : searchLexemes(primaryTerms);
  const query = lexemes.join(" | ");
  let evidence: Record<string, unknown>[];
  try {
    // Chunks holding more of the question's distinct words rank first, then
    // ts_rank_cd normalised by length. The savepoint keeps a parser error on an
    // unusual message from aborting the snapshot transaction (the driver would
    // rethrow it at commit): such a message offers no evidence and the run
    // hands off instead of wedging the queue.
    evidence = await tx.transaction(async (inner) => inner.execute(sql`
      select c.id, c.version_id as "versionId", c.ordinal, c.page, c.text,
        s.id as "sourceId", v.title, v.number as "versionNumber", v.audience,
        v.effective_from as "effectiveFrom", v.effective_until as "effectiveUntil"
      from knowledge_chunks c
      join knowledge_versions v on v.id = c.version_id
      join knowledge_sources s on s.id = v.source_id
      where s.inbox_id = ${inboxId} and v.audience = ${audience}
        and v.state = 'published' and v.effective_from <= now()
        and (v.effective_until is null or v.effective_until > now())
        and c.search_vector @@ to_tsquery('simple', ${query})
      order by (select count(*) from unnest(string_to_array(${primaryLexemes.join(" ")}, ' ')) as l(lexeme) where c.search_vector @@ to_tsquery('simple', l.lexeme)) desc,
        (select count(*) from unnest(string_to_array(${lexemes.join(" ")}, ' ')) as l(lexeme) where c.search_vector @@ to_tsquery('simple', l.lexeme)) desc,
        ts_rank_cd(c.search_vector, to_tsquery('simple', ${query}), 1) desc,
        s.id, v.number desc, c.ordinal, c.id
      limit 6
    `));
  } catch (error) {
    // Only a rejected tsquery means "this message retrieves nothing". Any other
    // failure (timeout, plan, index) must fail the run, never pass as missing
    // evidence. The driver wrapper carries the SQLSTATE on its cause.
    const code = (error as { cause?: { code?: string } }).cause?.code ?? (error as { code?: string }).code;
    if (code !== "42601" && code !== "54000") throw error;
    console.warn("knowledge_search_failed", code);
    return [];
  }
  const iso = (value: Date | string | null) => value === null ? null : new Date(value).toISOString();
  return (evidence as unknown as Array<Omit<KnowledgeEvidence, "effectiveFrom" | "effectiveUntil"> & { effectiveFrom: Date | string; effectiveUntil: Date | string | null }>)
    .map((row) => ({ ...row, effectiveFrom: iso(row.effectiveFrom)!, effectiveUntil: iso(row.effectiveUntil) }));
}

export type VocabularyWord = { word: string; chunks: number };
export type TermCorrection = { from: string; to: string };

// Optimal string alignment distance: insertions, deletions, substitutions and
// one adjacent transposition ("hostle" → "hostel" is one edit), stopping as
// soon as the distance must exceed max.
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, before[j - 2]! + 1);
      row.push(value);
      best = Math.min(best, value);
    }
    if (best > max) return max + 1;
    before = previous;
    previous = row;
  }
  return previous[b.length]!;
}

// A term the text already reaches (exactly, or as the start of a word, the
// way the tsquery matches) is left alone. Any other term of four or more
// letters is mended to the nearest word the text holds: one edit up to six
// letters, two beyond, and among equals the word more chunks use. A term with
// no near word stays as typed and simply matches nothing; digits are values
// and are never changed.
export function correctTerms(terms: string[], vocabulary: VocabularyWord[]): { terms: string[]; corrections: TermCorrection[] } {
  const corrections: TermCorrection[] = [];
  const mended = terms.map((term) => {
    if (term.length < 4 || /\p{N}/u.test(term)) return term;
    if (vocabulary.some(({ word }) => word === term || (term.length >= 3 && word.startsWith(term)))) return term;
    const max = term.length <= 6 ? 1 : 2;
    let best: { word: string; distance: number; chunks: number } | undefined;
    for (const { word, chunks } of vocabulary) {
      if (/\p{N}/u.test(word)) continue;
      // A typed word that runs past a real one ("applicationz") is a prefix miss, not a new word.
      const distance = Math.min(editDistance(term, word, max), editDistance(term, word.slice(0, term.length), max) + (word.length > term.length ? 0 : max + 1));
      if (distance > max) continue;
      if (!best || distance < best.distance || (distance === best.distance && chunks > best.chunks)) best = { word, distance, chunks };
    }
    if (!best) return term;
    corrections.push({ from: term, to: best.word });
    return best.word;
  });
  return { terms: [...new Set(mended)], corrections };
}

// Staff search across every source the viewer can see: the text of each
// source's published version and of any draft, so an administrator can find
// what a visitor question would reach before and after publishing. Matching
// and the words-held-first order are the assistant's own (see search), and a
// passage the assistant may cite right now outranks one it may not, so the
// top of the list is what a visitor would actually be told.
export async function searchKnowledgePassages(db: Database, actor: StaffUser, input: { query: string }): Promise<{ passages: KnowledgePassage[]; corrections: TermCorrection[] }> {
  if (!input.query.trim() || input.query.length > 200) throw new AppError("invalid_knowledge", 400, "Use a query of 1–200 characters.");
  const typed = searchTerms(input.query);
  return db.transaction(async (tx) => {
    const live = await requireLiveActor(tx, actor);
    if (!typed.length) return { passages: [], corrections: [] };
    const visible = sql`v.state in ('published', 'draft')
      and (${live.role === "admin"} or exists (select 1 from inbox_grants g where g.inbox_id = s.inbox_id and g.user_id = ${live.id}))`;
    // The words the visible text actually holds, so a misspelt term can be
    // mended to one of them before it reaches the tsquery.
    const words = await tx.execute(sql`
      select w.word, count(*)::int as chunks
      from knowledge_chunks c
      join knowledge_versions v on v.id = c.version_id
      join knowledge_sources s on s.id = v.source_id,
      unnest(tsvector_to_array(c.search_vector)) as w(word)
      where ${visible}
      group by w.word
    `);
    const { terms, corrections } = correctTerms(typed, words as unknown as VocabularyWord[]);
    if (!terms.length) return { passages: [], corrections };
    const lexemes = searchLexemes(terms);
    const query = lexemes.join(" | ");
    let rows: Record<string, unknown>[];
    try {
      rows = await tx.transaction(async (inner) => inner.execute(sql`
        with hits as (
          select c.id, c.ordinal, c.page, c.text, v.id as version_id, v.number, v.title, v.state, v.audience,
            v.effective_from, v.effective_until, s.id as source_id, s.inbox_id,
            (select count(*) from unnest(string_to_array(${lexemes.join(" ")}, ' ')) as l(lexeme) where c.search_vector @@ to_tsquery('simple', l.lexeme))::int as matched,
            (v.state = 'published' and v.audience = 'external' and v.effective_from <= now()
              and (v.effective_until is null or v.effective_until > now())) as live,
            ts_rank_cd(c.search_vector, to_tsquery('simple', ${query}), 1) as rank
          from knowledge_chunks c
          join knowledge_versions v on v.id = c.version_id
          join knowledge_sources s on s.id = v.source_id
          where ${visible}
            and c.search_vector @@ to_tsquery('simple', ${query})
          order by matched desc, live desc, rank desc, s.id, v.number desc, c.ordinal
          limit 12
        )
        select id as "chunkId", ordinal, page, source_id as "sourceId", inbox_id as "inboxId", title,
          version_id as "versionId", number as "versionNumber", state, audience,
          effective_from as "effectiveFrom", effective_until as "effectiveUntil", matched, live,
          ts_headline('simple', text, to_tsquery('simple', ${query}),
            'StartSel=' || chr(2) || ', StopSel=' || chr(3) || ', MaxWords=32, MinWords=14, ShortWord=1, MaxFragments=2, FragmentDelimiter=" … "') as snippet
        from hits order by matched desc, live desc, rank desc, source_id, number desc, ordinal
      `));
    } catch (error) {
      const code = (error as { cause?: { code?: string } }).cause?.code ?? (error as { code?: string }).code;
      if (code !== "42601" && code !== "54000") throw error;
      return { passages: [], corrections };
    }
    const iso = (value: unknown) => value === null ? null : new Date(value as string).toISOString();
    return { corrections, passages: rows.map((row) => ({ ...row, effectiveFrom: iso(row.effectiveFrom), effectiveUntil: iso(row.effectiveUntil) }) as unknown as KnowledgePassage) };
  }, snapshot);
}
