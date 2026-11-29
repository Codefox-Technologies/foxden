import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import * as awarenessProtocol from "y-protocols/awareness";
import { presenceUser } from "@/lib/collab/presence";
import { CLOSE, encodeWith, MSG } from "@/lib/collab/protocol";
import { sleep, startService, token, until } from "@/lib/test/collab";
import { seedDocPage, type Seeded } from "@/lib/test/factories";
import { LIMITS, type CollabService } from "./service";

// What one client may cost (security review S6): the awareness cap, presence bound to the
// connection's own client id, the message rate, and the connections a person may hold.
const services: CollabService[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.close();
  for (const s of services.splice(0)) await s.drain().catch(() => {});
});

async function serve() {
  const started = await startService();
  services.push(started.service);
  return started;
}

interface Raw {
  ws: WebSocket;
  /** Presence as this socket has heard it. */
  heard: awarenessProtocol.Awareness;
  joined: Promise<void>;
  closed: Promise<number>;
}

function raw(url: string, t: string): Raw {
  const ws = new WebSocket(`${url}?token=${encodeURIComponent(t)}`);
  ws.binaryType = "arraybuffer";
  sockets.push(ws);
  const heard = new awarenessProtocol.Awareness(new Y.Doc());
  heard.setLocalState(null);
  let joined!: () => void;
  const r: Raw = { ws, heard, joined: new Promise((res) => (joined = res)), closed: new Promise((res) => (ws.onclose = (ev) => res(ev.code))) };
  ws.onmessage = (ev) => {
    joined();
    const d = decoding.createDecoder(new Uint8Array(ev.data as ArrayBuffer));
    if (decoding.readVarUint(d) === MSG.awareness) awarenessProtocol.applyAwarenessUpdate(heard, decoding.readVarUint8Array(d), null);
  };
  return r;
}

/** An awareness message setting `state` for client `id`. */
function presence(id: number, state: unknown, clock = 1): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, 1);
  encoding.writeVarUint(e, id);
  encoding.writeVarUint(e, clock);
  encoding.writeVarString(e, JSON.stringify(state));
  return encodeWith(MSG.awareness, (w) => encoding.writeVarUint8Array(w, encoding.toUint8Array(e)));
}

const viewer = (s: Seeded) => token(s, { canEdit: false });

describe("what one client may cost", () => {
  it("refuses an awareness message past the cap", async () => {
    const s = await seedDocPage();
    const { url } = await serve();
    const a = raw(url, await viewer(s));
    await a.joined;
    a.ws.send(presence(11, { user: { name: "x".repeat(5000) } }));
    expect(await a.closed).toBe(CLOSE.refused);
  });

  it("lets a connection set its own presence only, never another's", async () => {
    const s = await seedDocPage();
    const { url } = await serve();
    const [alice, mallory, watcher] = [raw(url, await viewer(s)), raw(url, await viewer(s)), raw(url, await viewer(s))];
    await Promise.all([alice.joined, mallory.joined, watcher.joined]);
    // All three are one account, so their names are one name (stamped by the service: presence.int.test.ts);
    // `caret` is the part of a state each client describes for itself.
    alice.ws.send(presence(111, { caret: "alice" }));
    await until(() => watcher.heard.getStates().get(111)?.caret === "alice", 5000, "Alice's presence");

    mallory.ws.send(presence(222, { caret: "mallory" })); // its own: bound to 222
    await until(() => watcher.heard.getStates().has(222), 5000, "Mallory's presence");
    mallory.ws.send(presence(111, { caret: "alice (spoofed)" }, 9)); // someone else's
    mallory.ws.send(presence(333, { caret: "bob" })); // a second identity
    await sleep(500);
    expect(watcher.heard.getStates().get(111)).toEqual({ caret: "alice", user: presenceUser("Test Admin", s.userId) });
    expect(watcher.heard.getStates().has(333)).toBe(false);
    expect(mallory.ws.readyState).toBe(WebSocket.OPEN);
  });

  it("closes a connection that sends faster than its share", async () => {
    const s = await seedDocPage();
    const { url } = await serve();
    const a = raw(url, await viewer(s));
    await a.joined;
    for (let i = 0; i < LIMITS.messages.burst + 100; i++) a.ws.send(presence(7, { i }, i + 1));
    expect(await a.closed).toBe(CLOSE.busy);
  });

  it("caps the connections one person holds", async () => {
    const s = await seedDocPage();
    const { url } = await serve();
    const held = Array.from({ length: LIMITS.connectionsPerUser }, () => null).map(async () => {
      const r = raw(url, await viewer(s));
      await r.joined;
      return r;
    });
    await Promise.all(held);
    const over = raw(url, await viewer(s));
    expect(await over.closed).toBe(CLOSE.busy);
    // One goes; the next is let in.
    (await held[0]!).ws.close();
    await sleep(300);
    const next = raw(url, await viewer(s));
    await next.joined;
    expect(next.ws.readyState).toBe(WebSocket.OPEN);
  });
});
