import { ALPHANUMERIC_ALPHABET, createIdFactory } from "@codefox/shared/ids/index.ts";

export const alphabet = ALPHANUMERIC_ALPHABET;

/**
 * Every id Cape Calls mints, with the three-letter prefix the boundary
 * contract (`06` r2 §1.1, ID-2) assigns it. The prefix is part of the type:
 * a mismatched prefix is a validation error, not a lookup miss.
 *
 * Ids are RANDOM, not time-sortable — the contract says so explicitly
 * (`06` r2 §1.4), because ordering comes from an explicit field
 * (`logPosition` / `orderingTimestamp` / `receiveOrdinal`), never from the id.
 */
export type IdPrefix =
  // foxden house ids (same meaning as Pampas and Corsac)
  | "usr" // a person who signs in
  | "ses" // agent session: one agent, one login, one device
  | "key" // scoped API key
  | "job" // durable job
  // scope
  | "tnt" // tenant: one call centre or BPO
  | "cli" // client: a BPO's own customer
  | "cnx" // CRM connection: one installation of one CRM for one client
  | "fdl" // 0062 (plan 06 P1): one event for Fennec and where it stands
  // the call, as the ACD sees it
  | "int" // interaction: one customer contact
  | "qvs" // queue visit
  | "ofr" // offer of one interaction to one agent
  | "ogp" // offer group (ring-all)
  | "seg" // segment: one agent's ownership of an interaction
  | "att" // attempt: one customer-directed origination
  | "leg" // one call leg
  | "med" // media session: a place where legs hear each other
  | "clm" // dialler claim on an agent
  | "cbk" // callback request
  | "cmp" // campaign
  // commands and their dispatches
  | "opr" // operation: one intended effect, possibly several commands
  | "cmd" // command
  | "sub" // submission: one dispatch attempt of a command (knowledge attaches here)
  // media artefacts
  | "rec" // recording
  | "rsg" // recording segment
  | "frk" // media fork
  // observations, as the adapter sees them
  | "obs" // one normalised observation
  | "acn" // adapter connection
  | "sqs" // sequence scope (adapter-owned; provider ids never leak)
  | "ndg" // media node generation, per node process instance
  | "dln" // deadline token
  // policy, money and admission
  | "rsv" // reservation in the single ledger
  | "pol" // policy decision (lawful-call admission)
  | "jtk" // browser join token
  | "adm" // admission row authorising one member of a media session
  | "pdr" // personal-data reference (never crosses to a driver)
  // Store-local, and deliberately not in `06` r2 §1's table: the erasable raw
  // store's own key, which `rawPayloadRef` points at. It names a row of bytes
  // we keep so an erasure can delete them without tearing a hole in the event
  // log that referenced them (`05` OB-13) — not a concept the boundary reasons
  // about. It is minted here rather than borrowed from a neighbouring prefix
  // so that a provider payload can never be mistaken for an observation.
  | "raw"
  // Store-local: a provisioned inbound number's row id. The boundary reasons
  // about the number → client MAPPING (OBS-3) but never about a row that holds
  // it, because the E.164 is the identity everywhere else. The row still needs
  // a key, and it gets its own prefix so a number can never be mistaken for the
  // client it routes to.
  | "num"
  // Also store-local: the instruction token's own row id. The boundary names
  // the *token* (`05` OB-9) but never an id for it, because to the contract an
  // instruction request is a request rather than a resource. It gets its own
  // prefix rather than borrowing `jtk`: a join token and an instruction token
  // are presented on different paths and refused for different reasons, and a
  // shared prefix would make a log line ambiguous about which was spent.
  | "itk"
  // Store-local adapter binding; provider identity stays behind this reference.
  | "bnd"
  // Store-local (stage 6 B3): a phone-number order an admin placed in Settings → Provider.
  | "nor"
  // Store-local decision, event-log and unresolved-record row identities.
  | "dcs" | "evt" | "unr"
  // Store-local plan 03 P1: a do-not-call (suppression) entry.
  | "sup"
  // Store-local plan 03 P3: the admission's ledgers — a logged admin setting (D9), a consent or existing-customer
  // record, and a registry clearance.
  | "aov" | "cns" | "rgc"
  // Store-local M1 rows: the business-hours calendar and its dated days, and a
  // missed-call / voicemail worklist item (`02` §4.11, `03` §1.7).
  | "cal" | "cdy" | "wli"
  // Store-local 0048 (plan 03 P6): a list, one of its leads, a lead's number, and a saved column mapping.
  | "lst" | "led" | "lnm" | "ltp"
  // Store-local 0090 (CC-31): one row of a person's notification feed.
  | "ntf"
  // Store-local: a reconciler lookup (RN-8) and a takeover inventory (FX-6).
  | "rlk" | "inv"
  // Store-local M1 slice 3 rows: a hold span, a transfer, and a queue (the
  // one M1 queue per client, named so a menu option and a transfer can point
  // at it).
  | "hsp" | "trf" | "que"
  // Store-local M1 slice 4: an admin's invitation of a user.
  | "uiv"
  // Store-local M1 slice 3b: an allowlisted external transfer destination.
  | "xtd"
  // Store-local 0037 (plan 04 Phase 1): a lead's assignment of a waiting caller.
  | "oas"
  // Store-local 0040 (plan 05 A1): a transcript revision, and an admin's "never send to AI" number.
  | "trn" | "ans"
  // Store-local 0050 (plan 04 Phase 4): a lead's monitor session, and one supervision (listen, whisper, barge) of a call
  // (`spv`: plan 04's `sup_` is already the do-not-call entry's).
  | "mon" | "spv"
  // Store-local 0041 (plan 04 Phase 2): a consult of a colleague (warm transfer, three-way). `cns` is a consent record.
  | "csl"
  // Store-local 0047 (plan 04 Phase 3): a pause of a call's recording for sensitive details.
  | "rps"
  // Store-local 0052 (plan 05 A2–A4): a call's AI analysis, a pre-fill gate row, and a lead's blind outcome label.
  | "ana" | "opg" | "olb"
  // Store-local 0053 (plan 03 P7): an outcome set (a campaign is `cmp`, above).
  | "ocs"
  // Store-local 0065 (plan 07 P3): an agent's power run on a campaign.
  | "pwr"
  // Store-local 0078: a caller prompt in the tenant's library, and one stored audio file a prompt plays (AI or upload).
  | "prm" | "pau"
  // Store-local CC-25: one MCP call event waiting for Codefox Admin's audit rail (`mcp_call_out`), and one MCP OAuth
  // authorization code (`oauth_auth_codes`; the client ids are the shared core's own `mcpc_…`).
  | "mco" | "oac"
  // Store-local 0096: a call an assistant asked the agent's console to place (`call_requests`).
  | "clr"
  // Store-local 0097 (CC-44): what an agent's browser measured of a call's sound (`call_audio_reports`).
  | "aur"
  // Store-local 0103: the agent's rating of how a call sounded (`call_ratings`).
  | "crt";

export const newId: (prefix: IdPrefix) => string = createIdFactory<IdPrefix>({ kind: "random", alphabet, length: 16 });

const BODY = new RegExp(`^[${alphabet}]{16}$`);

/**
 * True when `id` is an id **we could have minted** with this prefix.
 *
 * The alphabet check is the part that matters. A prefix-and-length test accepts
 * `leg_` followed by sixteen spaces, or sixteen slashes — which is fine while
 * ids only ever come from `newId`, and stops being fine the moment one arrives
 * from a URL, a webhook or a CRM. `06` r2 ID-2 makes a mismatched prefix a
 * validation error rather than a lookup miss; this is that validation.
 */
export function hasPrefix(id: string, prefix: IdPrefix): boolean {
  return id.startsWith(`${prefix}_`) && BODY.test(id.slice(prefix.length + 1));
}
