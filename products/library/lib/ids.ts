import { ALPHANUMERIC_ALPHABET, createIdFactory } from "@codefox/shared/ids/index.ts";

export const alphabet = ALPHANUMERIC_ALPHABET;

/**
 * Every id Library mints, with its three-letter prefix (the house shape Cape and Corsac use). An
 * organisation's id is not minted: it is `org_<domain>`, from `orgIdForDomain` in the shared
 * tenancy package, so products agree on a tenant without sharing a table. A session's id is the
 * digest of its token (`sessionDigest`).
 */
export type IdPrefix =
  | "usr" // a person or an agent
  | "spc" // a space
  | "spt" // a space type (lib/spaces/types.ts)
  | "pge" // a page: a doc, an artifact or a file
  | "ver" // a version of a page
  | "clh" // a clash held for a person to resolve
  | "prp" // a proposal: a suggested change to a doc (lib/proposals)
  | "ppr" // a proposed page: an AI's new doc waiting for a person to accept it (lib/proposals/new-page.ts)
  | "thr" // a comment thread (lib/comments)
  | "cmt" // a comment in a thread
  | "job" // an outbox job
  | "soe" // a suite event, in suite_event_outbox (lib/suite-events)
  | "aud" // an audit row
  | "key" // a person's MCP key (its row; the key itself is `lbk_`)
  | "oac" // an OAuth authorization code's row
  | "mco" // an MCP call on the audit rail's outbox
  | "mcs" // an MCP session, as /api/mcp names it to a client
  | "shr" // a share of a page (a colleague, an address or a link)
  | "shv" // a view through a share
  | "shc" // a verification code sent to an outsider
  | "gst" // a step of a room's gate (lib/rooms/gate)
  | "gac" // an acceptance of a gate's terms
  | "gvf" // an address a gate's step verified
  | "gan" // answers given at a gate's step
  | "gap" // an ask for a gate's approval, and its decision
  | "gss" // a gate step's state at a source outside Library
  | "gev" // an event from a gate step's source
  | "rnd" // a PDF asked of the renderer (lib/render/jobs.ts)
  | "rom" // a room (lib/rooms)
  | "rit" // an item in a room
  | "rpp" // a person a held room is for, until a person publishes it (lib/rooms/prepare.ts)
  | "rwh" // a space or a folder added to a room whole (room_entries, lib/rooms/whole.ts)
  | "rpb" // a publication to a room: an item added, a new version, an item removed
  | "inv" // a room's invitee
  | "rev" // something that happened in a room (room_events)
  | "vis" // a visit to a room
  | "rqn" // a question a visitor sent
  | "rrp" // an answer to a visitor's question (room_replies, 0045)
  | "ntf" // a notification in someone's inbox
  | "csd" // a document a gate's step made in Corsac (lib/integrations/corsac)
  | "lku" // a lookup Library asks Fennec (lib/integrations/fennec/lookup.ts)
  | "brn" // a run of the brain, and the MCP session id of every write it makes (lib/brain/runs.ts)
  | "bit" // something a run of the brain made (lib/brain/runs.ts)
  | "bfu" // a follow-up the brain drafted for a room's reader (lib/brain/followup)
  | "bcl" // a load of past calls from Arctic, an admin's (lib/brain/listen/load.ts)
  | "osd"; // a version a person recorded as sent outside Library (lib/history/sent-outside.ts)

export const newId: (prefix: IdPrefix) => string = createIdFactory<IdPrefix>({ kind: "random", alphabet, length: 16 });
