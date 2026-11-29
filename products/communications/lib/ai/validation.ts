import { z } from "zod/v3";
import { staleRelativeNote, type AiContext, type ReplyPolicy } from "./prompts";
import { STOPWORDS } from "@/lib/knowledge/stopwords";
import type { AiCitation, AiKind } from "./types";
const body = z.string().trim().min(1).max(10_000);
// A needs_review body is discarded below, so it may be empty or null; a draft's may not.
const replySchema = z.object({
  decision: z.enum(["draft", "needs_review", "social", "clarify", "converse"]), body: z.string().trim().max(10_000).nullable(),
  // Hard limits. The prompt asks for at most three citations, 300-character quotes
  // and a 600-character body; the citation count is enforced, the quote and body
  // caps here are ceilings and the prompt's figures are advisory. An absent
  // evidence key means none: a draft still needs a citation below, so only
  // needs_review is affected.
  evidence: z.array(z.object({ chunkId: z.string().uuid(), quote: z.string().min(1).max(1_200) }).strict()).max(6).default([]),
  reason: z.enum(["missing_evidence", "conflicting_evidence", "unsafe_request", "person_requested"]).nullable(),
}).strict();
const summarySchema = z.object({ body, messageIds: z.array(z.string().uuid()).min(1).max(50) }).strict();
export type ValidatedOutput = { state: "ready" | "needs_review" | "social" | "clarify" | "converse"; body: string | null; citations: AiCitation[]; messageIds: string[]; reason: string | null };

// Leak checks guard what may be sent. Reject recognizable citation destination
// syntax, not every ambiguous slash phrase. This cannot establish semantic
// grounding or universal secrecy.
function leaks(text: string): boolean {
  if (/(?:https?:|file:|smb:|www\.|(?:^|[\s("'])\/|\]\([^)]*\/|\.\.?\/|\\)/i.test(text) || /[0-9a-f]{8}-[0-9a-f-]{27}/i.test(text)) return true;
  if (/\b(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*(?::\d{1,5})?\//i.test(text)) return true;
  // A slash alone also appears in ordinary prose. Bare citation paths need
  // a filename extension or a recognized product route prefix.
  const relativePaths = text.match(/[\p{L}\p{N}_~.%+-]+(?:\/[\p{L}\p{N}_~.%+-]+)+/gu) ?? [];
  return relativePaths.some((path) => /\.[a-z][a-z0-9]*$/i.test(path.replace(/\.+$/, "")) || /^(?:api|knowledge|inbox|conversations|ai-runs)\//i.test(path));
}

// Words that state a fact the way a source would: counts and amounts, ordinals
// past the second, months (not "may"), weekdays and clock words, plus any digit.
// A conversational reply may use one only when the visitor already did.
const FACT_WORDS = /\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|twentieth|thirtieth|january|february|march|april|june|july|august|september|october|november|december|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|noon|midnight|o'clock|half past|quarter (?:past|to))\b|\p{N}+/giu;
function statesFact(text: string, visitorText: string): boolean {
  if (/[\p{Sc}@]|\]\(/u.test(text)) return true;
  const said = new Set(visitorText.toLowerCase().match(FACT_WORDS) ?? []);
  return (text.toLowerCase().match(FACT_WORDS) ?? []).some((token) => !said.has(token));
}
// A warm draft's numbers must each appear in the offered evidence or in what the
// visitor wrote (compared as values, so 08:00 matches 8; list markers ignored).
function unsourcedNumber(body: string, sources: string[]): boolean {
  const values = (text: string) => (text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "").match(/\p{N}+/gu) ?? []).map(Number);
  const known = new Set(sources.flatMap(values));
  return values(body).some((value) => !known.has(value));
}

// Citation comparison ignores the typography a model reintroduces when it
// condenses a source: NFKC and case, quote marks it adds around a title
// ("Password Query" for Password Query), dash and ellipsis variants, and
// whitespace including line breaks.
export function normalizeCitationText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['"`‘’“”„‟‚‛]/g, "")
    .replace(/[–—‒−]/g, "-")
    .replace(/…/g, "...")
    .replace(/\s+/g, " ")
    .trim();
}

// Content words of two or more letters/digits, after the same normalisation.
// Function words ("the", "to", "of") are left out: they match any prose, so a
// filler quote could otherwise clear the coverage bar against any chunk.
function citationTokens(text: string): string[] {
  return (normalizeCitationText(text).match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((token) => !STOPWORDS.has(token));
}

// A quote matches its chunk exactly, or after normalisation, or — for a quote
// the model genuinely condensed — when at least 80% of its content words
// appear in the chunk (at least three of them) and every number it states
// does too. The number rule keeps the check that caught a misquoted time: a
// condensed timetable keeps its numbers, "08:00 to 20:00" for "08:00 to 16:30"
// does not. Matching constrains attribution; it does not prove entailment.
export function quoteMatchesChunk(quote: string, chunkText: string): boolean {
  if (!quote.trim()) return false;
  if (chunkText.includes(quote)) return true;
  const normalizedQuote = normalizeCitationText(quote);
  const normalizedChunk = normalizeCitationText(chunkText);
  if (normalizedQuote && normalizedChunk.includes(normalizedQuote)) return true;
  const quoteTokens = [...new Set(citationTokens(quote))];
  if (quoteTokens.length < 3) return false;
  const chunkNumbers = new Set(normalizedChunk.match(/\p{N}+/gu) ?? []);
  if ((normalizedQuote.match(/\p{N}+/gu) ?? []).some((number) => !chunkNumbers.has(number))) return false;
  const chunkTokens = new Set(citationTokens(chunkText));
  const covered = quoteTokens.filter((token) => chunkTokens.has(token)).length;
  return covered * 5 >= quoteTokens.length * 4;
}

export function validateOutput(kind: AiKind, text: string, context: AiContext, policy?: ReplyPolicy): ValidatedOutput {
  try {
    if (text.length > 30_000) throw new Error();
    // One markdown fence pair around the object is tolerated; anything else around it is not.
    const fenced = /^```[a-z]*\s*([\s\S]*?)\s*```$/i.exec(text.trim());
    const json: unknown = JSON.parse(fenced ? fenced[1]! : text);
    if (kind === "summary") {
      const output = summarySchema.parse(json);
      if (new Set(output.messageIds).size !== output.messageIds.length || output.messageIds.some((id) => !context.messages.some((m) => m.id === id))) throw new Error();
      return { state: "ready", body: output.body, citations: [], messageIds: output.messageIds, reason: context.truncated ? "history_truncated" : null };
    }
    const output = replySchema.parse(json);
    // The policy shapes. Both are accepted only while the policy allows them
    // (clarify also only while the conversation's one clarification is unused);
    // anything else — flags off, a malformed shape, a clarify that names a URL —
    // degrades to the same needs_review / missing_evidence the run would have
    // reached without the policy. The social line itself is never model text.
    // With the conversational switch off, its shapes are as invalid as before it existed.
    const conversational = policy?.conversational === true;
    if (!conversational && (output.decision === "converse" || output.reason === "person_requested" || output.evidence.length > 3)) throw new Error();
    const visitorText = context.messages.filter((m) => m.kind === "incoming").map((m) => m.body).join("\n");
    // The conversational switch: a converse (or a clarify, which it replaces) is
    // the model's own words, accepted while the conversation's run of them is
    // under the limit and only without the obvious shapes of a sourced fact
    // (digits, number, month, weekday and clock words the visitor did not use
    // first; currency; addresses; links). Facts go out only in a cited draft.
    if (output.decision === "converse" || (output.decision === "clarify" && conversational)) {
      const words = output.body ?? "";
      if (conversational && policy?.converseAllowed === true && words.length >= 1 && words.length <= 500 && !leaks(words) && !statesFact(words, visitorText))
        return { state: "converse", body: words, citations: [], messageIds: [], reason: null };
      return { state: "needs_review", body: null, citations: [], messageIds: [], reason: "missing_evidence" };
    }
    if (output.decision === "social") {
      if (policy?.socialReply === true && output.body === "" && output.evidence.length === 0 && output.reason === null)
        return { state: "social", body: null, citations: [], messageIds: [], reason: null };
      return { state: "needs_review", body: null, citations: [], messageIds: [], reason: "missing_evidence" };
    }
    if (output.decision === "clarify") {
      // A low-effort model often adds evidence or a reason to a clarify; both
      // are dropped rather than rejected, since a clarify sends neither.
      const question = output.body ?? "";
      if (policy?.clarifyAllowed === true && question.length >= 1 && question.length <= 300 && !leaks(question))
        return { state: "clarify", body: question, citations: [], messageIds: [], reason: null };
      return { state: "needs_review", body: null, citations: [], messageIds: [], reason: "missing_evidence" };
    }
    // A needs_review body is discarded, so a refusal that names the URL it
    // refused keeps its reason; the leak check only guards what may be sent.
    const body = output.decision === "draft" ? output.body ?? "" : "";
    if (leaks(body)) throw new Error();
    // Every citation must quote an offered external chunk, but a quote the
    // model re-laid-out is still that chunk's text: match tolerantly and keep
    // the model's wording for staff to see. A citation that matches nothing —
    // or names a chunk never offered — is dropped rather than fatal; a draft
    // still needs one to survive. A chunk quoted several times (one document
    // often lands in one chunk) is cited once, by its first excerpt, in order
    // of first appearance.
    const citations: AiCitation[] = [];
    for (const reference of output.evidence) {
      const source = context.evidence.find((e) => e.id === reference.chunkId && e.audience === "external");
      if (!source || !quoteMatchesChunk(reference.quote, source.text)) continue;
      if (citations.some((c) => c.chunkId === source.id)) continue;
      citations.push({ chunkId: source.id, versionId: source.versionId, title: source.title, versionNumber: source.versionNumber, page: source.page, quote: reference.quote });
    }
    if (output.decision === "draft" && (!body || !citations.length || output.reason !== null)) throw new Error();
    if (output.decision === "draft" && conversational && unsourcedNumber(body, [...context.evidence.filter((e) => e.audience === "external").map((e) => e.text), visitorText])) throw new Error();
    // A draft offered a stale relative-day notice is never sent, whether or not
    // it cites the notice. The prompt asks the model to date a notice from its
    // effectiveFrom, and a model at low reasoning effort does not: on the live
    // evaluation Sonnet 5 sent a three-week-old "this Friday" notice as current
    // at low, low with the note, and medium — and the commoner failure is the
    // quieter one, answering confidently from the ordinary value while a notice
    // that may override it sits unread in the same evidence. Whether the notice
    // still applies is the question a person must settle, so the offer decides
    // it here, not the model or its effort.
    if (output.decision === "draft" && context.evidence.some((source) => staleRelativeNote(source, new Date()) !== null))
      return { state: "needs_review", body: null, citations, messageIds: [], reason: "conflicting_evidence" };
    if (output.decision === "needs_review" && output.reason === null) throw new Error();
    return { state: output.decision === "draft" ? "ready" : "needs_review", body: output.decision === "draft" ? body : null, citations, messageIds: [], reason: output.reason };
  } catch {
    return { state: "needs_review", body: null, citations: [], messageIds: [], reason: "invalid_output" };
  }
}
