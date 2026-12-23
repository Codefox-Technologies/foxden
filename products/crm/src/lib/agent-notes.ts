/**
 * The two note shapes an SDR agent writes over MCP: a Signal read is a header line and labelled
 * one-sentence lines, a pre-sit note is a URL line (`Pre-sit page: <url>` or `Pre-sit room: <url>`) and
 * two or three sentences. Anything else is an ordinary note (null), and nothing here throws. The header is
 * the phrase alone or followed by its separator, so a rep's "Signal read failed on unit 4" stays a note.
 * Only http(s) URLs come back, so a note can never put a `javascript:` href on the page.
 */

interface SignalSource {
  board: string;
  date: string;
  url: string | null;
}

export interface SignalRead {
  kind: "signal-read";
  tier: number | null;
  door: string | null;
  /** In the order written, label without its colon. */
  fields: { label: string; value: string }[];
  /** From the Pain line, without its quote marks. */
  quote?: string;
  source: SignalSource | null;
}

export interface PresitNote {
  kind: "presit";
  /** A page anyone with the link opens, or a Library room, whose own page is for the team only. */
  shape: "page" | "room";
  url: string;
  text: string;
}

export type AgentNote = SignalRead | PresitNote;

// The separators are the ones the kicker split in parseSignalRead understands.
const HEADER = /^signal read(?:\s+[·|-]\s|\s*$)/i;
const LABELLED = /^([A-Z][A-Za-z ]{0,23}):\s*(.*)$/;
const PRESIT = /^pre-sit (page|room):\s*(\S+)\s*$/i;
const URL_RE = /https?:\/\/[^\s<>"]+/i;
const QUOTE_RE = /"([^"]+)"|“([^”]+)”/;

const lines = (body: string) =>
  body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

const trimStop = (s: string) => s.trim().replace(/[.;,]+$/, "").trim();

function httpUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const url = raw.replace(/[.,;)]+$/, "");
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

/** "Example Jobs ad, 28 Sep · https://..." gives board, date, url. */
function parseSource(value: string): SignalSource {
  const url = httpUrl(value.match(URL_RE)?.[0]);
  const cut = value.lastIndexOf(" · ");
  const lead = trimStop(cut >= 0 ? value.slice(0, cut) : value.replace(URL_RE, ""));
  const comma = lead.indexOf(",");
  const board = (comma >= 0 ? lead.slice(0, comma) : lead).replace(/\s+ad$/i, "").trim();
  const date = comma >= 0 ? trimStop(lead.slice(comma + 1)) : "";
  return { board, date, url };
}

function parseSignalRead(rows: string[]): SignalRead | null {
  let tier: number | null = null;
  let door: string | null = null;
  for (const part of rows[0]!.split(/\s+·\s+|\s+\|\s+|\s+-\s+/).slice(1)) {
    const word = trimStop(part);
    const t = word.match(/^tier\s*(\d+)$/i);
    if (t) tier = Number(t[1]);
    else if (word) door = word;
  }

  const fields: { label: string; value: string }[] = [];
  for (const row of rows.slice(1)) {
    const m = row.match(LABELLED);
    if (m) fields.push({ label: m[1]!.trim(), value: m[2]!.trim() });
    else if (fields.length > 0) fields[fields.length - 1]!.value += ` ${row}`;
  }
  if (fields.length === 0) return null;

  const pain = fields.find((f) => /^pain$/i.test(f.label));
  const q = pain?.value.match(QUOTE_RE);
  const quote = q ? (q[1] ?? q[2])?.trim() : undefined;
  const src = fields.find((f) => /^source$/i.test(f.label));

  return {
    kind: "signal-read",
    tier,
    door,
    fields,
    ...(quote ? { quote } : {}),
    source: src ? parseSource(src.value) : null,
  };
}

export function parseAgentNote(body: string | null | undefined): AgentNote | null {
  try {
    if (!body) return null;
    const rows = lines(body);
    const first = rows[0];
    if (!first) return null;
    if (HEADER.test(first)) return parseSignalRead(rows);
    const presit = first.match(PRESIT);
    if (presit) {
      const url = httpUrl(presit[2]);
      const shape = presit[1]!.toLowerCase() === "room" ? "room" : "page";
      return url ? { kind: "presit", shape, url, text: rows.slice(1).join(" ") } : null;
    }
    return null;
  } catch {
    return null;
  }
}

export function agentNoteSummary(body: string): string {
  const note = parseAgentNote(body);
  return note?.kind === "signal-read" ? lines(body)[0]! : body;
}

const PHONE = /\+\d[\d ()-]{6,}\d/g;

export function splitPhones(value: string): ({ text: string } | { text: string; tel: string })[] {
  const out: ({ text: string } | { text: string; tel: string })[] = [];
  let at = 0;
  for (const m of value.matchAll(PHONE)) {
    if (m.index! > at) out.push({ text: value.slice(at, m.index) });
    out.push({ text: m[0], tel: `+${m[0].replace(/\D/g, "")}` });
    at = m.index! + m[0].length;
  }
  if (at < value.length) out.push({ text: value.slice(at) });
  return out;
}
