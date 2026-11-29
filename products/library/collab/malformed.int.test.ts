import { describe, expect, it } from "vitest";
import { answers, collabUp, sleep, spawnCollab, token } from "@/lib/test/collab";
import { seedDocPage } from "@/lib/test/factories";

// A malformed message (security review S1). One from any token holder (a reader is enough) used to
// throw inside ws's synchronous 'message' listener (lib0 throws on a truncated varint, the awareness
// protocol on a state that is not JSON), and the collab service process exited for every page; so did
// a frame ws itself refuses, whose 'error' event had no listener. Now each closes its socket only.
const PORT = Number(process.env.COLLAB_TEST_PORT || 3501);

function sendRaw(url: string, t: string, bytes: Uint8Array, early = false): Promise<void> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${url}?token=${encodeURIComponent(t)}`);
    ws.binaryType = "arraybuffer";
    // Early: while the token is checked and the page loads (kept, and replayed once it joins).
    if (early) ws.onopen = () => (ws.send(bytes), resolve());
    // Otherwise once the server's first message (sync step 1) says the connection has joined its room.
    else
      ws.onmessage = () => {
        ws.send(bytes);
        resolve();
      };
    ws.onclose = () => resolve();
  });
}

describe("the collab service and a malformed message", () => {
  for (const [label, bytes, early] of [
    ["a truncated varint (one byte 0x80)", new Uint8Array([0x80]), false],
    ["a truncated varint sent before it joined", new Uint8Array([0x80]), true],
    ["an awareness message whose state is not JSON", awarenessNotJson(), false],
    ["an update that is not Yjs", new Uint8Array([2, 1, 3, 0xff, 0xff, 0xff]), false],
    ["a message past the size cap", new Uint8Array(17 * 1024 * 1024), false],
  ] as const) {
    it(`survives ${label}`, async () => {
      const s = await seedDocPage();
      const collab = spawnCollab({ COLLAB_PORT: String(PORT), GIT_SHA: "review" });
      try {
        await collabUp(PORT);
        const url = `ws://127.0.0.1:${PORT}/collab`;
        await sendRaw(url, await token(s, { canEdit: label.startsWith("an update") }), bytes, early);
        await sleep(1500);
        const alive = collab.child.exitCode === null && (await answers(PORT));
        if (!alive) console.error(collab.stderr.join("").slice(-1500));
        expect(alive).toBe(true);
      } finally {
        collab.child.kill("SIGKILL");
        await collab.exited;
      }
    }, 60_000);
  }
});

/** type 1 (awareness), then a varUint8Array holding: 1 entry, clientID 7, clock 1, state "{not json". */
function awarenessNotJson(): Uint8Array {
  const state = new TextEncoder().encode("{not json");
  const inner = [0x01, 0x07, 0x01, state.length, ...state];
  return new Uint8Array([0x01, inner.length, ...inner]);
}
