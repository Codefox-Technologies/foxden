import * as decoding from "lib0/decoding";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { WebSocket } from "ws";
import type { SessionHooks } from "@/lib/collab/hooks";
import { encodeUpdate, MSG } from "@/lib/collab/protocol";
import { getDb } from "@/lib/db/client";
import { holds, sleep, storedDoc, type } from "@/lib/test/collab";
import { seedDocPage } from "@/lib/test/factories";
import { createSessionHooks } from "@/lib/write/session";
import { Room, type Conn } from "./room";

/**
 * The room's acknowledgements (durability review D2). §6.2's promise is that nothing a client is told
 * is saved can be lost. A room used to trim each queued update against the doc AND the batch's earlier,
 * not yet committed, updates; one left with nothing new was acknowledged without being appended, so
 * when the earlier copy's append then failed, the duplicate was still acknowledged: "Saved" for an
 * edit the log never got. Now an update is trimmed only against what commits with it.
 *
 * The duplicate is ordinary: a client that reconnects while its old socket's update is still queued
 * replays "everything the server lacks" (the server's doc does not hold the queued update yet), so the
 * same update sits in the queue twice, once per socket, and is coalesced into one batch.
 */
interface FakeSocket {
  readonly OPEN: 1;
  readyState: number;
  sent: Uint8Array[];
  closed: number | null;
  send(msg: Uint8Array): void;
  close(code: number): void;
}
function fakeSocket(): FakeSocket {
  const s: FakeSocket = {
    OPEN: 1,
    readyState: 1,
    sent: [],
    closed: null,
    send(msg) {
      s.sent.push(msg);
    },
    close(code) {
      s.closed = code;
      s.readyState = 3;
    },
  };
  return s;
}
const acksOf = (s: FakeSocket) =>
  s.sent.flatMap((m) => {
    const d = decoding.createDecoder(m);
    return decoding.readVarUint(d) === MSG.ack ? [decoding.readVarUint(d)] : [];
  });

describe("the room's acknowledgements", () => {
  it("never acknowledges an update whose only appended copy failed", async () => {
    const s = await seedDocPage();
    const real = createSessionHooks(getDb());
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const hooks: SessionHooks = {
      ...real,
      async appendEdit(input) {
        calls++;
        if (calls === 1) await gate; // the pump is busy committing an earlier edit
        if (calls === 2) throw new Error("connection terminated unexpectedly"); // a transient failure
        return real.appendEdit(input);
      },
    };
    const room = new Room(s.pageId, {
      db: getDb(),
      hooks,
      access: async () => true,
      compactAfter: { updates: 1e9, bytes: 1e12 },
      locks: { hold: async () => {}, release: async () => {}, close: async () => {} },
      onAck() {},
      onClosed() {},
      log() {},
    });
    await room.load();
    const claims = { userId: s.userId, organisationId: s.organisationId, pageId: s.pageId, canEdit: true, epoch: 0 } as Conn["claims"];
    const oldSocket = fakeSocket();
    const newSocket = fakeSocket();
    const oldConn: Conn = { socket: oldSocket as unknown as WebSocket, claims, awarenessIds: new Set() };
    const newConn: Conn = { socket: newSocket as unknown as WebSocket, claims, awarenessIds: new Set() };
    room.join(oldConn);

    // The browser's doc: an earlier edit, then the edit that matters.
    const browser = new Y.Doc();
    const updates: Uint8Array[] = [];
    browser.on("update", (u: Uint8Array) => updates.push(u));
    type(browser, "warm-up");
    type(browser, "the edit that must not be lost");
    const [warm, edit] = updates as [Uint8Array, Uint8Array];

    room.receive(oldConn, encodeUpdate(1, warm));
    await sleep(100); // appendEdit #1 is under way and held
    room.receive(oldConn, encodeUpdate(2, edit)); // queued behind it
    // The old socket drops; the browser reconnects and replays what the server's doc lacks.
    room.join(newConn);
    const replay = Y.encodeStateAsUpdate(browser, Y.encodeStateVector(room.doc));
    room.receive(newConn, encodeUpdate(3, replay));
    release();
    await sleep(500);

    expect(calls).toBeGreaterThanOrEqual(2);
    expect(oldSocket.closed).not.toBeNull(); // its append failed: closed, nothing acknowledged after the warm-up
    const stored = await storedDoc(s.pageId);
    // The invariant: an acknowledged update is in the log (it used to be acknowledged, 3, without it).
    expect({ acked: acksOf(newSocket), stored: holds(stored, edit) }).not.toEqual({ acked: [3], stored: false });
    expect(acksOf(newSocket).includes(3) ? holds(stored, edit) : true, "acknowledged, but not in the log").toBe(true);
    room.close();
  });
});
