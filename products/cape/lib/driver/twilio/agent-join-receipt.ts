import { JOIN_TOKEN, joinTokenHash } from "@/lib/tokens/join";
import { sid } from "./fields";

/**
 * The browser's join token arrives in the body here, so only these typed scalars survive, each once and schema-valid; everything else, the token
 * included, contributes to a count and a byte total. The token leaves as a hash in memory, persisted only after it has matched a minted row.
 */
const IDENTITY = /^client:(ses|mon)_[A-Za-z0-9]{16}$/;
function providerField(name: string, value: string): boolean {
  switch (name) {
    case "AccountSid": return sid("AC", value);
    case "CallSid": return sid("CA", value);
    case "ApplicationSid": return sid("AP", value);
    case "From": return IDENTITY.test(value);
    case "Direction": return value === "inbound";
    default: return false;
  }
}

interface AgentJoinRedaction {
  tokenHashes: string[];
  bodyRedacted: true;
  fieldPolicy: { id: "twilio-agent-join-v1"; omittedFields: "count-and-total-bytes"; omittedBody: { fieldCount: number; byteSize: number };
    omittedQuery: { fieldCount: number; byteSize: number } };
}

/**
 * The console never puts anything in the query, so none of it is kept: a token misplaced there must not reach the
 * receipt's URL.
 */
export function redactAgentJoinUrl(url: string): { url: string; omittedQuery: { fieldCount: number; byteSize: number } } {
  const question = url.indexOf("?");
  if (question < 0) return { url, omittedQuery: { fieldCount: 0, byteSize: 0 } };
  const terms = url.slice(question + 1).split("&").filter(Boolean);
  return { url: url.slice(0, question), omittedQuery: { fieldCount: terms.length, byteSize: terms.reduce((n, t) => n + Buffer.byteLength(t), 0) } };
}

export function redactAgentJoin(bytes: Uint8Array) {
  const raw = Buffer.from(bytes).toString("latin1");
  const fields = new URLSearchParams(Buffer.from(raw, "latin1").toString("utf8"));
  const counts = new Map<string, number>();
  for (const name of fields.keys()) counts.set(name, (counts.get(name) ?? 0) + 1);
  const kept: Record<string, string> = {};
  const omitted = { fieldCount: 0, byteSize: 0 };
  for (const term of raw.split("&")) {
    if (!term) continue;
    const eq = term.indexOf("=");
    const name = new URLSearchParams(`${term.slice(0, eq < 0 ? term.length : eq)}=`).keys().next().value ?? "";
    const value = eq < 0 ? "" : new URLSearchParams(`v=${term.slice(eq + 1)}`).get("v") ?? "";
    if (counts.get(name) === 1 && providerField(name, value)) kept[name] = value;
    else { omitted.fieldCount++; omitted.byteSize += term.length; }
  }
  const presented = fields.getAll("joinToken");
  const candidate = presented.length === 1 && JOIN_TOKEN.test(presented[0]) ? joinTokenHash(presented[0]) : null;
  const redaction: AgentJoinRedaction = { tokenHashes: [], bodyRedacted: true,
    fieldPolicy: { id: "twilio-agent-join-v1", omittedFields: "count-and-total-bytes", omittedBody: omitted, omittedQuery: { fieldCount: 0, byteSize: 0 } } };
  return { kept, rawBody: Buffer.from(new URLSearchParams(kept).toString(), "utf8"), redaction, candidateTokenHash: candidate };
}
