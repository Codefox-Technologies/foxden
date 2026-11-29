import { JOIN_TOKEN, joinTokenHash } from "@/lib/tokens/join";
import { telnyxIds } from "./fields";

/**
 * What the receipt of a Telnyx agent-join instruction fetch may keep (slice 3;
 * rulings 27 and 28, exactly as `twilio/agent-join-receipt.ts` applies them).
 *
 * The browser's join token travels as a custom SIP header on its `newCall`
 * INVITE (`X-Cape-Join`), and Telnyx hands INVITE headers to the TeXML fetch as
 * `SipHeader_<name>` form fields — TX-E4 captured `SipHeader_P-Attestation-Indicator`
 * that way on the inbound fetch. That a *custom* `X-` header arrives the same
 * way on a parked credential-connection leg is TX-E1, unconfirmed until the
 * first real call; the name is matched case-insensitively for that reason, and
 * must still occur exactly once.
 *
 * Only these typed scalars survive, each once and schema-valid; everything
 * else, the token included, contributes to a count and a byte total. The token
 * leaves as a hash in memory only, and the route persists it only after it has
 * matched a minted `join_tokens` row.
 *
 * v2 (after the first real call): the caller-id fields are kept as
 * bounded printable text — `From`, `FromSipUri`, `CallerId`, `CallerName`,
 * `CallingPartyType`, `To`, `ToSipUri`. The second real call (inbox 479) ran a
 * `callerNumber: "cape-probe"` probe and it reached `From` and `FromSipUri`, so
 * they are evidence only and never authority; the join token is. None is a
 * secret: the page chose them or Telnyx did. And the NAMES of omitted fields are recorded (never their
 * values), so a receipt says what else arrived: v1 counted 8 omitted fields on
 * the real call and could not say which.
 */
export const JOIN_HEADER = "X-Cape-Join";
/** Must equal the console's `JOIN_DESTINATION` (`app/console/softphone/telnyx.ts`; a unit test pins them together). */
export const JOIN_DESTINATION = "cape-agent-join";

/**
 * Review E1 B1: the parked leg is addressed to `JOIN_DESTINATION` at any host.
 * Every real WebRTC fetch (inbox 479, 486) had `ToSipUri` =
 * `cape-agent-join@sip.telnyx.eu`; `.com` is the other edge, so the host is not
 * pinned. A call INTO the credential connection from outside — to a gencred's
 * or the connection's SIP user, or a DID — is addressed to that user instead,
 * so this is the one field that separates our leg from it (the token alone is a
 * bearer the caller chooses to send).
 */
export function isJoinDestination(uri: string | null | undefined): boolean {
  const m = /^(?:sips?:)?([^@:;]+)@[^@\s]+$/.exec(uri ?? "");
  return !!m && m[1] === JOIN_DESTINATION;
}
const JOIN_FIELD = `sipheader_${JOIN_HEADER.toLowerCase()}`;

/** Printable ASCII, bounded: caller-id evidence, never parsed as authority by the receipt itself. */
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

export interface TelnyxAgentJoinRedaction {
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
