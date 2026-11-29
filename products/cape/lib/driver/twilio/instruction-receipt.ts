import { createHash } from "node:crypto";
import { sequence, sid } from "./fields";

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const MAX_CANDIDATES = 128;
const MAX_URL_BYTES = 8192;

// Rulings 27/28: only scalar, schema-valid fields consumed by this checkpoint
// enter the derivative. Everything else contributes to aggregate counts/sizes.
function providerField(name: string, value: string): boolean {
  switch (name) {
    case "AccountSid": return sid("AC", value);
    case "CallSid": return sid("CA", value);
    case "DialCallStatus": return ["answered", "completed", "busy", "no-answer", "failed", "canceled"].includes(value);
    case "DialCallDuration":
      try { return sequence(value) !== null; } catch { return false; }
    default: return false;
  }
}
export interface InstructionRedaction {
  /** Persistable evidence only after lookup against instruction_tokens. */
  tokenHashes: string[];
  bodyRedacted: boolean;
  fieldPolicy: {
    id: "twilio-dial-action-v2";
    omittedFields: "count-and-total-bytes";
    byteSizeBasis: "raw-field-terms-without-separators";
    omittedBody: { fieldCount: number; byteSize: number };
    omittedQuery: { fieldCount: number; byteSize: number };
    opaqueBodyBytes?: number;
  };
}

function decode(value: string): string {
  return new URLSearchParams(`v=${value}`).get("v")!;
}

/** Verify original bytes/URL first. This is a labelled DERIVATIVE: it cannot
 * independently reproduce or reverify the original signature (OB-9 / 9L A7).
 * Rulings 27/28 omit unknown, malformed and repeated fields. Only aggregate
 * counts and raw byte sizes survive: no chosen-input comparison digests.
 * Span replacement still uses minted-shape candidates and never grows input. */
export function redactInstruction(url: string, bytes: Uint8Array, form: boolean) {
  if (Buffer.byteLength(url) > MAX_URL_BYTES) throw new Error("instruction_redaction_limit");
  const question = url.indexOf("?"), query = question < 0 ? "" : url.slice(question + 1);
  const candidates = new Set<string>();
  for (const [name, token] of new URLSearchParams(query)) {
    if (name === "t" && TOKEN.test(token)) {
      candidates.add(token);
      if (candidates.size > MAX_CANDIDATES) throw new Error("instruction_redaction_limit");
    }
  }
  // Base64url tokens need only '-' escaped here. One matcher pass over decoded
  // input never visits replacement text, even for repeated query parameters.
  const matcher = candidates.size ? new RegExp([...candidates].map(t => t.replace(/-/g, "\\-")).join("|"), "g") : null;
  function redactValue(raw: string): string {
    if (!matcher) return raw;
    // Tokens are ASCII. Decode form bytes once, keeping their original spans.
    // Preserve unrelated raw bytes; the typed projection governs admission.
    const decoded: string[] = [], starts: number[] = [], ends: number[] = [];
    for (let i = 0; i < raw.length;) {
      const start = i;
      const escaped = raw[i] === "%" && /^[0-9a-f]{2}$/i.test(raw.slice(i + 1, i + 3));
      decoded.push(escaped ? String.fromCharCode(parseInt(raw.slice(i + 1, i + 3), 16)) : raw[i] === "+" ? " " : raw[i]);
      i += escaped ? 3 : 1;
      starts.push(start); ends.push(i);
    }
    let end = 0;
    const parts: string[] = [];
    for (const match of decoded.join("").matchAll(matcher)) {
      parts.push(raw.slice(end, starts[match.index]), "[redacted]");
      end = ends[match.index + match[0].length - 1];
    }
    parts.push(raw.slice(end));
    return parts.join("");
  }
  const omittedBody = { fieldCount: 0, byteSize: 0 }, omittedQuery = { fieldCount: 0, byteSize: 0 };
  function retainFields(raw: string, location: "query" | "body"): string {
    const kept: string[] = [];
    const text = (value: string) => location === "body" ? Buffer.from(value, "latin1").toString("utf8") : value;
    const occurrences = new Map<string, number>();
    for (const name of new URLSearchParams(text(raw)).keys()) occurrences.set(name, (occurrences.get(name) ?? 0) + 1);
    for (const term of raw.split("&")) {
      if (!term) continue;
      const equals = term.indexOf("="), rawName = equals < 0 ? term : term.slice(0, equals);
      const rawValue = equals < 0 ? "" : term.slice(equals + 1);
      const name = decode(text(rawName)), value = decode(text(rawValue));
      if (location === "body" && occurrences.get(name) === 1 && providerField(name, value)) {
        kept.push(`${name}=${redactValue(rawValue)}`);
      } else {
        const omitted = location === "body" ? omittedBody : omittedQuery;
        omitted.fieldCount++;
        // Original term bytes, including name and '=' when present, excluding
        // '&' separators. No per-field size/order/content is persisted.
        omitted.byteSize += location === "body" ? term.length : Buffer.byteLength(term);
        if (location === "query" && name === "t") kept.push("t=[redacted]");
      }
    }
    return kept.join("&");
  }
  const redactedQuery = retainFields(query, "query");
  const redactedUrl = question < 0 ? url : url.slice(0, question + 1) + redactedQuery;
  const before = Buffer.from(bytes).toString("latin1");
  const after = form ? retainFields(before, "body") : "";
  const redaction: InstructionRedaction = {
    tokenHashes: [], bodyRedacted: before !== after,
    fieldPolicy: { id: "twilio-dial-action-v2", omittedFields: "count-and-total-bytes",
      byteSizeBasis: "raw-field-terms-without-separators", omittedBody, omittedQuery,
      ...(!form ? { opaqueBodyBytes: bytes.byteLength } : {}) },
  };
  // Syntax makes a redaction candidate, not evidence of a Cape-minted token.
  // Keep these in memory, separate from the persistable redaction metadata.
  const candidateTokenHashes = [...candidates].map(token => createHash("sha256").update(token).digest("hex"));
  return { url: redactedUrl, rawBody: Buffer.from(after, "latin1"), redaction, candidateTokenHashes };
}
