/**
 * Redaction before storage (plan 05 A1, on by default: `ai_policies.redact`), and before any text is sent to an LLM
 * (stage 7c sends only what was stored). Best effort, and labelled so: it removes the numbers a call centre hears and
 * must not keep — card numbers, SA ID numbers, bank accounts — whether the transcriber wrote them as digits or as words.
 * It does not find a name, an address, a CVV or an expiry date.
 *
 * Review 7b C2 and its ruling:
 *  - **Per channel, across utterances.** People read a card or an ID in groups, pausing while the agent types, and the
 *    transcriber splits those groups into separate utterances. A lane's utterances are read as one stream: a run of
 *    digits carries on into the next utterance when it starts within 20 s of the last and nothing but separators or
 *    fillers lies between.
 *  - **Any run of 9 or more digits is removed** — cards, SA IDs and bank accounts, and a misheard or half-heard one.
 *    A 10-digit phone number is removed too; that is accepted (founder's ruling via the orchestrator).
 *  - Spoken forms: zero/oh/o/nought and one–nine; teens ("fifteen" → 15) and tens ("eighty" → 80, "eighty-five" → 85);
 *    "double"/"triple"/"treble" before a digit; fillers ("uh", "um", "er" …) inside a run; separators "/", "-",
 *    "dash", "hyphen", "slash", "space", and commas, full stops and colons.
 * A removed run becomes "[number removed]" in every utterance it touched. Only counts per kind are kept
 * (`transcripts.redactions`): `sa_id` (13 digits, a real date, the citizenship digit and Luhn), `card` (13–19 digits,
 * Luhn), `long_number` (anything else of 9+).
 */
export const REMOVED = "[number removed]";
export const MIN_RUN_DIGITS = 9;
export const RUN_WINDOW_MS = 20_000;
export type RedactionKind = "sa_id" | "card" | "long_number";

const UNITS: Record<string, string> = { zero: "0", oh: "0", o: "0", nought: "0", naught: "0", nil: "0", one: "1", two: "2", three: "3", four: "4",
  five: "5", six: "6", seven: "7", eight: "8", nine: "9" };
const TEENS: Record<string, string> = { ten: "10", eleven: "11", twelve: "12", thirteen: "13", fourteen: "14", fifteen: "15", sixteen: "16",
  seventeen: "17", eighteen: "18", nineteen: "19" };
const TENS: Record<string, string> = { twenty: "2", thirty: "3", forty: "4", fourty: "4", fifty: "5", sixty: "6", seventy: "7", eighty: "8", ninety: "9" };
const REPEAT: Record<string, number> = { double: 2, triple: 3, treble: 3 };
const FILLERS = new Set(["uh", "um", "er", "erm", "uhm", "umm", "ah", "eh", "hmm", "mm"]);
const SEPARATOR_WORDS = new Set(["dash", "hyphen", "space", "slash", "stroke"]);
/** What may sit between two digits of one run inside an utterance (and at an utterance's edge across a boundary). */
const SEPARATOR_CHARS = /^[\s,.\/\-–—:;]*$/;

export function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return digits.length > 0 && sum % 10 === 0;
}

export function isSaId(digits: string): boolean {
  if (!/^\d{13}$/.test(digits)) return false;
  const month = Number(digits.slice(2, 4)), day = Number(digits.slice(4, 6));
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  // Digit 11 is citizenship: 0 (citizen) or 1 (permanent resident); 2 is refugees (since 2017).
  if (!"012".includes(digits[10])) return false;
  return luhn(digits);
}

export function classify(digits: string): RedactionKind | null {
  if (digits.length < MIN_RUN_DIGITS) return null;
  if (isSaId(digits)) return "sa_id";
  if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return "card";
  return "long_number";
}

/** One token of one utterance: digits it stands for, a filler/separator word that may sit inside a run, or a word that ends it. */
interface Token { u: number; start: number; end: number; kind: "digits" | "soft" | "word"; digits: string }

function tokenise(text: string, u: number): Token[] {
  const words = [...text.matchAll(/\d+|[A-Za-z]+/g)], out: Token[] = [];
  const lower = (i: number) => words[i]?.[0].toLowerCase() ?? "";
  for (let i = 0; i < words.length; i++) {
    const w = words[i], raw = w[0], word = raw.toLowerCase(), start = w.index!, end = start + raw.length;
    const gapToNext = i + 1 < words.length ? text.slice(end, words[i + 1].index!) : null;
    if (/^\d+$/.test(raw)) out.push({ u, start, end, kind: "digits", digits: raw });
    else if (UNITS[word]) out.push({ u, start, end, kind: "digits", digits: UNITS[word] });
    else if (TEENS[word]) out.push({ u, start, end, kind: "digits", digits: TEENS[word] });
    else if (TENS[word]) {
      // "eighty five" / "eighty-five" is 85; "eighty" alone, or before "oh"/"zero", is 80.
      const next = lower(i + 1);
      if (UNITS[next] && UNITS[next] !== "0" && gapToNext !== null && /^[\s\-–]*$/.test(gapToNext)) {
        const n = words[++i];
        out.push({ u, start, end: n.index! + n[0].length, kind: "digits", digits: TENS[word] + UNITS[next] });
      } else out.push({ u, start, end, kind: "digits", digits: `${TENS[word]}0` });
    } else if (REPEAT[word] && (UNITS[lower(i + 1)] || /^\d$/.test(words[i + 1]?.[0] ?? ""))) {
      const n = words[++i], d = UNITS[n[0].toLowerCase()] ?? n[0];
      out.push({ u, start, end: n.index! + n[0].length, kind: "digits", digits: d.repeat(REPEAT[word]) });
    } else if (FILLERS.has(word) || SEPARATOR_WORDS.has(word)) out.push({ u, start, end, kind: "soft", digits: "" });
    else out.push({ u, start, end, kind: "word", digits: "" });
  }
  return out;
}

export interface LaneText { startMs: number; endMs: number; text: string }

/**
 * One lane's utterances with their long numbers removed, and how many of each kind went. The texts come back in the
 * same order; an utterance a run only passed through keeps everything around it.
 */
export function redactLane(lane: LaneText[], windowMs = RUN_WINDOW_MS): { texts: string[]; counts: Partial<Record<RedactionKind, number>> } {
  const tokens = lane.flatMap((t, u) => tokenise(t.text, u));
  type Run = { tokens: Token[]; digits: string };
  const runs: Run[] = [];
  let run: Run | null = null, last: Token | null = null;
  const joins = (a: Token, b: Token) => {
    if (a.u === b.u) return SEPARATOR_CHARS.test(lane[a.u].text.slice(a.end, b.start));
    // Across utterances: within the window, and only separators after a and before b (utterances between are empty
    // of tokens, or they would have been met first).
    return lane[b.u].startMs - lane[a.u].endMs <= windowMs && SEPARATOR_CHARS.test(lane[a.u].text.slice(a.end)) &&
      SEPARATOR_CHARS.test(lane[b.u].text.slice(0, b.start));
  };
  for (const t of tokens) {
    if (t.kind === "word") { run = null; last = null; continue; }
    if (t.kind === "soft") { if (run && last && !joins(last, t)) { run = null; } if (run) last = t; continue; }
    if (run && last && joins(last, t)) { run.tokens.push(t); run.digits += t.digits; }
    else { run = { tokens: [t], digits: t.digits }; runs.push(run); }
    last = t;
  }
  const counts: Partial<Record<RedactionKind, number>> = {};
  // Each utterance's cut: [start, end) of a run's part in it.
  const cuts: { start: number; end: number }[][] = lane.map(() => []);
  for (const r of runs) {
    const kind = classify(r.digits);
    if (!kind) continue;
    counts[kind] = (counts[kind] ?? 0) + 1;
    const byUtterance = new Map<number, Token[]>();
    for (const t of r.tokens) byUtterance.set(t.u, [...(byUtterance.get(t.u) ?? []), t]);
    for (const [u, ts] of byUtterance) cuts[u].push({ start: ts[0].start, end: ts[ts.length - 1].end });
  }
  const texts = lane.map((t, u) => {
    let out = "", cursor = 0;
    for (const c of cuts[u].sort((a, b) => a.start - b.start)) { out += t.text.slice(cursor, c.start) + REMOVED; cursor = c.end; }
    return out + t.text.slice(cursor);
  });
  return { texts, counts };
}

/** One text on its own (a lane of one utterance). */
export function redact(text: string): { text: string; counts: Partial<Record<RedactionKind, number>> } {
  const { texts, counts } = redactLane([{ startMs: 0, endMs: 0, text }]);
  return { text: texts[0], counts };
}
