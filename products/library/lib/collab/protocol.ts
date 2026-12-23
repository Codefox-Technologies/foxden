/**
 * The collab wire protocol: binary messages, each a lib0 varUint type and then its fields. Shared with the
 * browser, so nothing here may import Node.
 * Yjs' own sync has no acknowledgement, and an editor may say "Saved" only once an edit is committed, so
 * doc content travels from a browser only as `update`, never inside a sync message.
 * - `sync` (0), both: a y-protocols sync message. From the browser, step 1 only.
 * - `awareness` (1), both: a y-protocols awareness update.
 * - `update` (2), to the server: ack id, Yjs update. Ack ids rise for the provider's whole life.
 * - `ack` (3), to the browser: every `update` up to this id is committed.
 * - `save` (4), to the server: request id, note, and a name only when there is one.
 * - `saved` (5), to the browser: request id, version or refusal.
 * - `updating` (6), to the browser: a deploy is draining; reconnect shortly.
 * - `reset` (7), to the browser: epoch. The page was purged: discard every local copy.
 * - `refused` (8), to the browser: reason, before a refusing close.
 * - `clashes` (9), `comments` (11), `proposals` (12), to the browser: JSON lists, always whole, on joining
 * and on every change.
 * - `not-saved` (10), to the browser: reason, state vector. Every `update` after the last `ack` was
 * refused, and none is taken until the browser sends sync step 1 again and then what the server lacks.
 * A provider ignores a type it does not know, so one built before a type existed keeps working.
 */
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import type { LiveThread } from "@/lib/comments/live";
import type { LiveProposal } from "@/lib/proposals/live";

export type { LiveProposal, LiveThread };

/** A finished message: bytes over a plain ArrayBuffer, the only kind a socket's send() accepts. */
export type Frame = Uint8Array<ArrayBuffer>;
const frame = (e: encoding.Encoder): Frame => encoding.toUint8Array(e) as Frame;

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
   * No valid token (`token`), or its access has gone (`access`, once in): fetch a fresh one and reconnect.
   * Refused as it joined with a fresh token (`access`, `page`): final for the page.
   */
  unauthorised: 4401,
  /** A read-only connection sent content, or a message broke the protocol. Final: never retried. */
  refused: 4403,
  /** The page's epoch moved on (a purge). */
  reset: 4409,
} as const;

/**
 * Where the live side sits (base64 Yjs relative positions on the `default` fragment, which move with the
 * text), and both sides as markdown.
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

export function encodeUpdate(ackId: number, update: Uint8Array): Frame {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.update);
  encoding.writeVarUint(e, ackId);
  encoding.writeVarUint8Array(e, update);
  return frame(e);
}

export function encodeAck(ackId: number): Frame {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.ack);
  encoding.writeVarUint(e, ackId);
  return frame(e);
}

/** A `save`, with its name only when there is one: a message without it is the same bytes as before. */
export function encodeSave(requestId: number, note: string, name?: string): Frame {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.save);
  encoding.writeVarUint(e, requestId);
  encoding.writeVarString(e, note);
  if (name) encoding.writeVarString(e, name);
  return frame(e);
}

/** A `save` after its type: the name only when the message holds one. */
export function readSave(d: decoding.Decoder): { requestId: number; note: string; name?: string } {
  const requestId = decoding.readVarUint(d);
  const note = decoding.readVarString(d);
  const name = decoding.hasContent(d) ? decoding.readVarString(d) : "";
  return name ? { requestId, note, name } : { requestId, note };
}

export function encodeSaved(requestId: number, result: SaveResult): Frame {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.saved);
  encoding.writeVarUint(e, requestId);
  encoding.writeVarString(e, result.ok ? "" : result.reason);
  encoding.writeVarUint(e, result.ok ? result.version : 0);
  return frame(e);
}

export function readSaved(d: decoding.Decoder): { requestId: number; result: SaveResult } {
  const requestId = decoding.readVarUint(d);
  const reason = decoding.readVarString(d);
  const version = decoding.readVarUint(d);
  return { requestId, result: reason ? { ok: false, reason: reason as Exclude<SaveResult, { ok: true }>["reason"] } : { ok: true, version } };
}

export function encodeUpdating(): Frame {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.updating);
  return frame(e);
}

export function encodeReset(epoch: number): Frame {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.reset);
  encoding.writeVarUint(e, epoch);
  return frame(e);
}

export function encodeRefused(reason: string): Frame {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.refused);
  encoding.writeVarString(e, reason);
  return frame(e);
}

/** Why edits were not saved. */
export type NotSavedReason = "too-large";

export function encodeNotSaved(reason: NotSavedReason, stateVector: Uint8Array): Frame {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.notSaved);
  encoding.writeVarString(e, reason);
  encoding.writeVarUint8Array(e, stateVector);
  return frame(e);
}

export function readNotSaved(d: decoding.Decoder): { reason: NotSavedReason; stateVector: Uint8Array } {
  const reason = decoding.readVarString(d) as NotSavedReason;
  return { reason, stateVector: decoding.readVarUint8Array(d) };
}

export function encodeClashes(clashes: readonly LiveClash[]): Frame {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.clashes);
  encoding.writeVarString(e, JSON.stringify(clashes));
  return frame(e);
}

export function readClashes(d: decoding.Decoder): LiveClash[] {
  return JSON.parse(decoding.readVarString(d)) as LiveClash[];
}

export function encodeComments(threads: readonly LiveThread[]): Frame {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.comments);
  encoding.writeVarString(e, JSON.stringify(threads));
  return frame(e);
}

export function readComments(d: decoding.Decoder): LiveThread[] {
  return JSON.parse(decoding.readVarString(d)) as LiveThread[];
}

export function encodeProposals(proposals: readonly LiveProposal[]): Frame {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, MSG.proposals);
  encoding.writeVarString(e, JSON.stringify(proposals));
  return frame(e);
}

export function readProposals(d: decoding.Decoder): LiveProposal[] {
  return JSON.parse(decoding.readVarString(d)) as LiveProposal[];
}

/** A `sync` or `awareness` message: the type, then the y-protocols payload `write` puts. */
export function encodeWith(type: typeof MSG.sync | typeof MSG.awareness, write: (e: encoding.Encoder) => void): Frame {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, type);
  write(e);
  return frame(e);
}
