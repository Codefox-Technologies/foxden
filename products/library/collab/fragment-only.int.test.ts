import { count, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { WebSocket } from "ws";
import { CLOSE, encodeUpdate } from "@/lib/collab/protocol";
import { getDb } from "@/lib/db/client";
import { docUpdates } from "@/lib/db/schema";
import { YDOC_FRAGMENT } from "@/lib/doc/codec";
import { holds, sleep, storedDoc, type } from "@/lib/test/collab";
import { seedDocPage } from "@/lib/test/factories";
import { purgeDocText } from "@/lib/write/purge";
import { createSessionHooks } from "@/lib/write/session";
import { POSITION_MIGRATIONS, Room, type Conn } from "./room";

// Content outside the editor's fragment (security review S7b). An editor could append Yjs content to
// any root type: it reached no version, no search and no credential scan, was synced to every reader,
// and made a purge of that text refuse outright, so the page could not be purged at all. The room now
// refuses (and closes) an update that names any parent but the fragment, or keys an entry on it,
// with one exception that holds no text: the position migrations the editor's Yjs binding writes
// beside the fragment when an edit replaces a block (Enter, a heading). Refusing those refused the edit.
const SECRET = "ghp_Z8m3Qx7Lp2Rk9Vt4Wn6Bj1Ch5Df0Gs3Ea8Yu";

function fakeSocket() {
  const s = {
    OPEN: 1 as const,
    readyState: 1,
    closed: null as number | null,
    send() {},
    close(code: number) {
      s.closed = code;
      s.readyState = 3;
    },
  };
  return s;
}

/** The Yjs update `change` makes to a doc that already holds `base`. */
function updateOf(base: Y.Doc, change: (doc: Y.Doc) => void): Uint8Array {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(base));
  const before = Y.encodeStateVector(doc);
  change(doc);
  return Y.encodeStateAsUpdate(doc, before);
}

describe("an update outside the editor's fragment", () => {
  it("is refused and its connection closed, nothing is appended, and the page can still be purged", async () => {
    const s = await seedDocPage();
    const room = new Room(s.pageId, {
      db: getDb(),
      hooks: createSessionHooks(getDb()),
      access: async () => true,
      compactAfter: { updates: 1e9, bytes: 1e12 },
      locks: { hold: async () => {}, release: async () => {}, close: async () => {} },
      onAck() {},
      onClosed() {},
      log() {},
    });
    await room.load();
    const claims = { userId: s.userId, organisationId: s.organisationId, pageId: s.pageId, canEdit: true, epoch: 0 };
    const join = () => {
      const socket = fakeSocket();
      const conn: Conn = { socket: socket as unknown as WebSocket, claims, awarenessIds: new Set() };
      room.join(conn);
      return { socket, conn };
    };
    const logged = async () => (await getDb().select({ n: count() }).from(docUpdates).where(eq(docUpdates.pageId, s.pageId)))[0]!.n;

    // In the fragment: appended.
    const editor = join();
    const fine = updateOf(room.doc, (d) => type(d, `pasted ${SECRET}`));
    room.receive(editor.conn, encodeUpdate(1, fine));
    await sleep(300);
    expect(editor.socket.closed).toBeNull();
    expect(holds(await storedDoc(s.pageId), fine)).toBe(true);

    // A keyed entry on the fragment itself: what a map of that name would write there.
    const keyed = new Y.Doc();
    keyed.getMap(YDOC_FRAGMENT).set("k", SECRET);
    // What y-tiptap writes on Enter (`writePositionMigration`): positions, and the fragment's name.
    const migration = (d: Y.Doc, value: unknown, key = `${d.clientID}:${Y.getState(d.store, d.clientID)}`) => d.getMap(POSITION_MIGRATIONS).set(key, value);
    const entry = (d: Y.Doc) => ({
      version: 1,
      client: d.clientID,
      clock: Y.getState(d.store, d.clientID),
      seen: [...Y.decodeStateVector(Y.encodeStateVector(d))],
      transfers: [
        { source: { client: 7, clock: 3, length: 5 }, target: { client: 7, clock: 9, type: { client: 7, clock: 1 }, assoc: -1 } },
        { source: { client: 7, clock: 8, length: 1, boundary: "end" }, target: { client: 7, clock: 2, type: null, tname: YDOC_FRAGMENT, boundary: "start" } },
        { source: { client: 7, clock: 12, length: 2 }, target: null },
      ],
    });
    const enter = join();
    const split = updateOf(room.doc, (d) => d.transact(() => (type(d, "A new block."), migration(d, entry(d)))));
    room.receive(enter.conn, encodeUpdate(1, split));
    await sleep(300);
    expect(enter.socket.closed).toBeNull();
    expect(holds(await storedDoc(s.pageId), split)).toBe(true);
    const before = await logged();

    for (const hidden of [
      updateOf(room.doc, (d) => d.getMap("hidden").set("k", SECRET)),
      updateOf(room.doc, (d) => d.getText("notes").insert(0, SECRET)),
      Y.encodeStateAsUpdate(keyed),
      // Text through the migrations map: as a value, beside an entry, as a root's name, or as a key.
      updateOf(room.doc, (d) => migration(d, SECRET)),
      updateOf(room.doc, (d) => migration(d, { ...entry(d), note: SECRET })),
      updateOf(room.doc, (d) => migration(d, { ...entry(d), transfers: [{ source: { client: 1, clock: 1, length: 1 }, target: { client: 1, clock: 1, type: null, tname: SECRET } }] })),
      updateOf(room.doc, (d) => migration(d, entry(d), SECRET)),
    ]) {
      const { socket, conn } = join();
      room.receive(conn, encodeUpdate(1, hidden));
      expect(socket.closed).toBe(CLOSE.refused);
    }
    await sleep(300);
    expect(await logged()).toBe(before);

    room.close();
    const purged = await purgeDocText({ actorId: s.userId, organisationId: s.organisationId, pageId: s.pageId, text: SECRET, versions: [], reason: "leaked" });
    expect(purged).toMatchObject({ ok: true });
  });
});
