import { JOIN_TOKEN, joinTokenHash } from "@/lib/tokens/join";
import { telnyxIds } from "./fields";

/**
 * What the receipt of an agent-join fetch may keep: only these typed scalars, each once and schema-valid. Everything else, the join token
 * included, contributes to a count, a byte total and its field name. The token leaves as a hash in memory, persisted only after it has matched
 * a minted `join_tokens` row. The caller-id fields are evidence only, never authority: the page chooses them.
 */
export const JOIN_HEADER = "X-Cape-Join";
/** Must equal the console's `JOIN_DESTINATION` (`app/console/softphone/telnyx.ts`; a unit test pins them together). */
export const JOIN_DESTINATION = "cape-agent-join";

/**
 * The parked leg is addressed to `JOIN_DESTINATION`; the host is not pinned (`sip.telnyx.eu` or `.com`, by edge). An outside call into the
 * connection is addressed to its own user or number, so this is the one field that separates our leg from it.
 */
export function isJoinDestination(uri: string | null | undefined): boolean {
  const m = /^(?:sips?:)?([^@:;]+)@[^@\s]+$/.exec(uri ?? "");
  return !!m && m[1] === JOIN_DESTINATION;
}
const JOIN_FIELD = `sipheader_${JOIN_HEADER.toLowerCase()}`;

/** Caller-id evidence, never parsed as authority. */
const EVIDENCE = /^[\x20-\x7e]{0,256}$/;
const FIELD_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_OMITTED_NAMES = 32;

function providerField(name: string, value: string): boolean {
  switch (name) {
    case "AccountSid": return telnyxIds.uuid(value);
    case "CallSid": case "CallSidLegacy": return telnyxIds.call(value);
    case "ConnectionId": return /^[0-9]{1,32}$/.test(value);
    case "From": case "FromSipUri": case "CallerId": case "CallerName": case "CallingPartyType": case "To": case "ToSipUri":
      return EVIDENCE.test(value);
    case "Direction": return value === "inbound" || value === "outbound";
    case "CallStatus": return /^[a-z-]{1,32}$/.test(value);
    default: return false;
  }
}

interface TelnyxAgentJoinRedaction {
  tokenHashes: string[];
  bodyRedacted: true;
  fieldPolicy: { id: "telnyx-agent-join-v2"; omittedFields: "count-total-bytes-and-names"; omittedBody: { fieldCount: number; byteSize: number; names: string[] };
    omittedQuery: { fieldCount: number; byteSize: number } };
}

export function redactTelnyxAgentJoin(bytes: Uint8Array) {
  const raw = Buffer.from(bytes).toString("latin1");
  const fields = new URLSearchParams(Buffer.from(raw, "latin1").toString("utf8"));
  const counts = new Map<string, number>();
  for (const name of fields.keys()) counts.set(name, (counts.get(name) ?? 0) + 1);
  const kept: Record<string, string> = {};
  const omitted = { fieldCount: 0, byteSize: 0, names: [] as string[] };
  for (const term of raw.split("&")) {
    if (!term) continue;
    const eq = term.indexOf("=");
    const name = new URLSearchParams(`${term.slice(0, eq < 0 ? term.length : eq)}=`).keys().next().value ?? "";
    const value = eq < 0 ? "" : new URLSearchParams(`v=${term.slice(eq + 1)}`).get("v") ?? "";
    if (counts.get(name) === 1 && providerField(name, value)) kept[name] = value;
    else {
      omitted.fieldCount++; omitted.byteSize += term.length;
      const shown = FIELD_NAME.test(name) ? name : "(unprintable)";
      if (!omitted.names.includes(shown) && omitted.names.length < MAX_OMITTED_NAMES) omitted.names.push(shown);
    }
  }
  const presented = [...fields.entries()].filter(([name]) => name.toLowerCase() === JOIN_FIELD).map(([, value]) => value);
  const candidate = presented.length === 1 && JOIN_TOKEN.test(presented[0]) ? joinTokenHash(presented[0]) : null;
  const redaction: TelnyxAgentJoinRedaction = { tokenHashes: [], bodyRedacted: true,
    fieldPolicy: { id: "telnyx-agent-join-v2", omittedFields: "count-total-bytes-and-names", omittedBody: omitted, omittedQuery: { fieldCount: 0, byteSize: 0 } } };
  return { kept, rawBody: Buffer.from(new URLSearchParams(kept).toString(), "utf8"), redaction, candidateTokenHash: candidate };
}
