/**
 * The collab wire protocol (design §6.2, §15.2): binary WebSocket messages, each a lib0 varUint type
 * and then its fields. Shared by the collab service and the browser provider, so nothing here may
 * import Node.
 *
 * Yjs' own sync protocol has no acknowledgement, and an editor may say "Saved" only once the server
 * has committed an edit to the update log. So doc content travels from a browser only as `update`
 * (an ack id and a Yjs update), never inside a sync message, and the server answers `ack` with the
 * highest id it has committed. Every message:
 *
 * | Type | Direction | Fields | Means |
 * |------|-----------|--------|-------|
 * | `sync` (0) | both | a y-protocols sync message | Server to browser: step 1 (its state vector, answered with an `update` holding what the server lacks), step 2 (what the browser lacks), and live updates. Browser to server: step 1 only. |
 * | `awareness` (1) | both | a y-protocols awareness update | Cursors, selections and names. |
 * | `update` (2) | browser to server | ack id, Yjs update | Content to append. Ack ids rise for the provider's whole life. |
 * | `ack` (3) | server to browser | ack id | Every `update` up to this id is committed. |
 * | `save` (4) | browser to server | request id, note, and a name only when there is one | Save a version now (§6.3), named or not. A server reads the name only when the message holds one, so a client that sends none is read as before. |
 * | `saved` (5) | server to browser | request id, version or refusal | The answer to `save`. |
 * | `updating` (6) | server to browser | none | A deploy is draining the service: nothing more is acknowledged; reconnect shortly. |
 * | `reset` (7) | server to browser | epoch | The page was purged: discard every local copy and reload. |
 * | `refused` (8) | server to browser | reason | Sent before a refusing close (a read-only connection that sent an update). |
 * | `clashes` (9) | server to browser | JSON: `LiveClash[]` | The page's open clashes (§6.6), all of them: sent on joining and whenever the list changes (a write clashed, an edit or a person resolved one), so every client draws the same passages and drops a resolved one at once. Empty once the page is live again. |
 * | `not-saved` (10) | server to browser | reason, state vector | Every `update` this connection sent after its last `ack` was refused, and none it sends from now on is taken, until it sends sync step 1 again and then what the server lacks against this state vector. The connection stays open. The one reason is `too-large`: the edits would take the page past its size limit (§15.4). |
 * | `comments` (11) | server to browser | JSON: `LiveThread[]` | The page's comment threads (§6.8, lib/comments/live.ts), all of them: sent on joining and whenever they change. |
 * | `proposals` (12) | server to browser | JSON: `LiveProposal[]` | The page's open proposals (§6.7, lib/proposals/live.ts), all of them: sent on joining and whenever they change. |
 *
 * A provider built before a type existed ignores it: its switch has no default, so an unknown type passes
 * harmlessly. That is how 11 and 12 reach providers already open when phase 3 was deployed.
 *
 * A refused edit is final for that edit, never a dropped connection: the provider keeps it, says so,
 * and sends nothing more until its person changes something (lib/collab/client.ts). So is a message
 * the service's WebSocket refuses before reading it, closing with `CLOSE.tooBig`.
 */
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import type { LiveThread } from "@/lib/comments/live";
import type { LiveProposal } from "@/lib/proposals/live";

export type { LiveProposal, LiveThread };

export const MSG = {
  sync: 0,
  awareness: 1,
  update: 2,
  ack: 3,
  save: 4,
  saved: 5,
  updating: 6,
  reset: 7,
  refused: 8,
  clashes: 9,
  notSaved: 10,
  comments: 11,
  proposals: 12,
} as const;

/** The close codes the provider acts on. */
export const CLOSE = {
  /** The service is draining for a deploy (WebSocket's "service restart"). */
  updating: 1012,
  /** The server could not commit an update: reconnect, and the sync replays it. */
  failed: 1011,
  /** Too many connections, or messages, from this client: reconnect later (WebSocket's "try again later"). */
  busy: 1013,
  /** A message larger than the service takes (WebSocket's "message too big"): that edit is too large to save. */
  tooBig: 1009,
  /**
   * No valid token (reason `token`), or the access it carried has gone (`access`, once in): fetch a
   * fresh one and reconnect, which the app may refuse. Refused as it joined, with a fresh token
   * (`access`, `page`): final for the page.
   */
  unauthorised: 4401,
  /** A read-only connection sent content, or a message broke the protocol. Final: never retried. */
  refused: 4403,
  /** The page's epoch moved on (a purge). */
  reset: 4409,
} as const;

/**
 * One open clash as a client draws it (lib/write/clash.ts's `ClashRanges`, less the base): where the
 * live side sits in the doc (base64 Yjs relative positions on the `default` fragment, which move
 * with the text), and both sides as markdown.
 */
export interface LiveClash {
  id: string;
  incomingVersion: number;
  start: string;
  end: string;
  live: string;
  incoming: string;
}

export type SaveResult = { ok: true; version: number } | { ok: false; reason: "clash" | "unchanged" | "failed" | "offline" };

export function encodeUpdate(ackId: number, update: Uint8Array): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.update);
  encoding.writeVarUint(e, ackId);
  encoding.writeVarUint8Array(e, update);
  return encoding.toUint8Array(e);
}

export function encodeAck(ackId: number): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.ack);
  encoding.writeVarUint(e, ackId);
  return encoding.toUint8Array(e);
}

/** A `save`, with its name only when there is one: a message without it is the same bytes as before. */
export function encodeSave(requestId: number, note: string, name?: string): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.save);
  encoding.writeVarUint(e, requestId);
  encoding.writeVarString(e, note);
  if (name) encoding.writeVarString(e, name);
  return encoding.toUint8Array(e);
}

/** A `save` after its type: the name only when the message holds one. */
export function readSave(d: decoding.Decoder): { requestId: number; note: string; name?: string } {
  const requestId = decoding.readVarUint(d);
  const note = decoding.readVarString(d);
  const name = decoding.hasContent(d) ? decoding.readVarString(d) : "";
  return name ? { requestId, note, name } : { requestId, note };
}

export function encodeSaved(requestId: number, result: SaveResult): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.saved);
  encoding.writeVarUint(e, requestId);
  encoding.writeVarString(e, result.ok ? "" : result.reason);
  encoding.writeVarUint(e, result.ok ? result.version : 0);
  return encoding.toUint8Array(e);
}

export function readSaved(d: decoding.Decoder): { requestId: number; result: SaveResult } {
  const requestId = decoding.readVarUint(d);
  const reason = decoding.readVarString(d);
  const version = decoding.readVarUint(d);
  return { requestId, result: reason ? { ok: false, reason: reason as Exclude<SaveResult, { ok: true }>["reason"] } : { ok: true, version } };
}

export function encodeUpdating(): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.updating);
  return encoding.toUint8Array(e);
}

export function encodeReset(epoch: number): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.reset);
  encoding.writeVarUint(e, epoch);
  return encoding.toUint8Array(e);
}

export function encodeRefused(reason: string): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.refused);
  encoding.writeVarString(e, reason);
  return encoding.toUint8Array(e);
}

/** Why edits were not saved. */
export type NotSavedReason = "too-large";

export function encodeNotSaved(reason: NotSavedReason, stateVector: Uint8Array): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.notSaved);
  encoding.writeVarString(e, reason);
  encoding.writeVarUint8Array(e, stateVector);
  return encoding.toUint8Array(e);
}

export function readNotSaved(d: decoding.Decoder): { reason: NotSavedReason; stateVector: Uint8Array } {
  const reason = decoding.readVarString(d) as NotSavedReason;
  return { reason, stateVector: decoding.readVarUint8Array(d) };
}

export function encodeClashes(clashes: readonly LiveClash[]): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.clashes);
  encoding.writeVarString(e, JSON.stringify(clashes));
  return encoding.toUint8Array(e);
}

export function readClashes(d: decoding.Decoder): LiveClash[] {
  return JSON.parse(decoding.readVarString(d)) as LiveClash[];
}

export function encodeComments(threads: readonly LiveThread[]): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.comments);
  encoding.writeVarString(e, JSON.stringify(threads));
  return encoding.toUint8Array(e);
}

export function readComments(d: decoding.Decoder): LiveThread[] {
  return JSON.parse(decoding.readVarString(d)) as LiveThread[];
}

export function encodeProposals(proposals: readonly LiveProposal[]): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.proposals);
  encoding.writeVarString(e, JSON.stringify(proposals));
  return encoding.toUint8Array(e);
}

export function readProposals(d: decoding.Decoder): LiveProposal[] {
  return JSON.parse(decoding.readVarString(d)) as LiveProposal[];
}

/** A `sync` or `awareness` message: the type, then the y-protocols payload `write` puts. */
export function encodeWith(type: typeof MSG.sync | typeof MSG.awareness, write: (e: encoding.Encoder) => void): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, type);
  write(e);
  return encoding.toUint8Array(e);
}
