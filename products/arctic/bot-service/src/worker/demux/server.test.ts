import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { encodeAudioFrame, type DemuxMessage } from "./frames.js";
import { startDemuxServer } from "./server.js";

function connected(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
}
function closed(ws: WebSocket): Promise<number> {
  return new Promise((resolve) => ws.once("close", (code) => resolve(code)));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("demux server", () => {
  it("delivers audio + heartbeat messages from a tokened client", async () => {
    const seen: DemuxMessage[] = [];
    const server = await startDemuxServer({ token: "s3cret", onMessage: (m) => seen.push(m) });
    expect(server.url).toBe(`ws://127.0.0.1:${server.port}/?token=s3cret`);
    const ws = new WebSocket(server.url);
    await connected(ws);
    ws.send(
      encodeAudioFrame({
        receiverKey: 1, csrc: 42, sampleRate: 48_000, wallMs: 1000,
        samples: Int16Array.from([1, 2, 3]),
      })
    );
    ws.send(JSON.stringify({ kind: "heartbeat", wallMs: 1001, counters: { framesSent: 1 } }));
    ws.send(Buffer.from("garbage-that-is-long-enough-to-reach-the-header-parse"));
    for (let i = 0; i < 50 && seen.length < 2; i++) await sleep(20);
    ws.close();
    await server.stop();
    expect(seen.map((m) => m.kind).sort()).toEqual(["audio", "heartbeat"]);
    expect(server.counters().malformed).toBe(1);
    expect(server.counters().connections).toBe(1);
    expect(server.counters().messages).toBe(2);
  });

  it("rejects a client with a wrong token", async () => {
    const server = await startDemuxServer({ token: "right", onMessage: () => {} });
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/?token=wrong`);
    ws.on("error", () => {});
    const code = await closed(ws).catch(() => 0);
    await server.stop();
    expect(code).toBe(4401);
    expect(server.counters().rejectedConnections).toBe(1);
    expect(server.counters().connections).toBe(0);
  });

  it("survives an onMessage handler that throws", async () => {
    const warnings: string[] = [];
    const server = await startDemuxServer({
      token: "t",
      warn: (m) => warnings.push(m),
      onMessage: () => {
        throw new Error("handler boom");
      },
    });
    const ws = new WebSocket(server.url);
    await connected(ws);
    ws.send(JSON.stringify({ kind: "heartbeat", wallMs: 1, counters: {} }));
    ws.send(JSON.stringify({ kind: "heartbeat", wallMs: 2, counters: {} }));
    for (let i = 0; i < 50 && server.counters().messages < 2; i++) await sleep(20);
    ws.close();
    await server.stop();
    expect(server.counters().messages).toBe(2);
    expect(warnings).toHaveLength(1); // warned once, not per message
  });

  it("stop() is idempotent and closes live clients", async () => {
    const server = await startDemuxServer({ token: "t", onMessage: () => {} });
    const ws = new WebSocket(server.url);
    await connected(ws);
    const clientClosed = closed(ws); // attach BEFORE stop — the event races it
    await server.stop();
    await server.stop();
    await clientClosed;
    expect(ws.readyState).toBe(WebSocket.CLOSED);
  });
});
