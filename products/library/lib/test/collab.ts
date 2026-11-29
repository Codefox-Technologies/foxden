/**
 * What the collab service's tests share: tokens for a seeded page, Node clients running the real
 * provider over a fake IndexedDB, sockets that record what was sent and acknowledged or that can be
 * cut like a dropped network, and the checks every durability test ends with.
 */
import "fake-indexeddb/auto";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { eq } from "drizzle-orm";
import { IDBFactory } from "fake-indexeddb";
import * as decoding from "lib0/decoding";
import * as Y from "yjs";
import { createCollabService, type CollabServiceOptions } from "@/collab/service";
import { CollabProvider } from "@/lib/collab/client";
import { recordingSessionHooks } from "@/lib/collab/hooks";
import { indexedDbStore } from "@/lib/collab/local-store";
import { MSG } from "@/lib/collab/protocol";
import { mintCollabToken } from "@/lib/collab/token";
import { getDb, pgClient, type Db } from "@/lib/db/client";
import { docState, docUpdates } from "@/lib/db/schema";
import { YDOC_FRAGMENT } from "@/lib/doc/codec";
import { loadDoc } from "@/lib/doc/log";
import type { Seeded } from "./factories";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until(check: () => boolean | Promise<boolean>, ms = 10_000, what = "condition"): Promise<void> {
  for (const end = Date.now() + ms; !(await check()); await sleep(20)) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
}

export function token(s: Pick<Seeded, "userId" | "organisationId" | "pageId">, opts: { canEdit?: boolean; epoch?: number } = {}): Promise<string> {
  return mintCollabToken(
    { userId: s.userId, organisationId: s.organisationId, pageId: s.pageId, canEdit: opts.canEdit ?? true, epoch: opts.epoch ?? 0 },
    process.env.APP_SECRET!,
  );
}

/** What one client's sockets sent and had acknowledged, update by update. */
export interface Ledger {
  sent: Uint8Array[];
  acked: Uint8Array[];
  /** Milliseconds from each update's send to its acknowledgement. */
  latencies: number[];
}

/** A socket the test controls: it records into `ledger`, and `cut()` drops it like a lost network. */
export interface Net {
  down: boolean;
  ledger: Ledger;
  open: Set<WebSocket>;
  cut(): void;
  /** Updates sent on the open sockets and not yet acknowledged. */
  inFlight(): number;
}

export function net(): Net {
  const n: Net = {
    down: false,
    ledger: { sent: [], acked: [], latencies: [] },
    open: new Set(),
    cut() {
      n.down = true;
      for (const ws of n.open) ws.close();
    },
    inFlight() {
      let count = 0;
      for (const ws of n.open) count += (ws as unknown as { pending: Map<number, unknown> }).pending.size;
      return count;
    },
  };
  return n;
}

function socketClass(n: Net): typeof WebSocket {
  return class TestSocket extends WebSocket {
    readonly pending = new Map<number, { update: Uint8Array; at: number }>();
    constructor(url: string | URL, protocols?: string | string[]) {
      // A dead port while the network is down: the provider sees a failed connection, as it would.
      super(n.down ? "ws://127.0.0.1:9/collab" : url, protocols);
      n.open.add(this);
      this.addEventListener("close", () => n.open.delete(this));
      this.addEventListener("message", (ev) => {
        const d = decoding.createDecoder(new Uint8Array(ev.data as ArrayBuffer));
        if (decoding.readVarUint(d) !== MSG.ack) return;
        const upTo = decoding.readVarUint(d);
        const now = performance.now();
        for (const [id, { update, at }] of this.pending) {
          if (id > upTo) continue;
          n.ledger.acked.push(update);
          n.ledger.latencies.push(now - at);
          this.pending.delete(id);
        }
      });
    }
    override send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
      const bytes = data as Uint8Array;
      const d = decoding.createDecoder(bytes);
      if (decoding.readVarUint(d) === MSG.update) {
        const ackId = decoding.readVarUint(d);
        const update = decoding.readVarUint8Array(d);
        this.pending.set(ackId, { update, at: performance.now() });
        n.ledger.sent.push(update);
      }
      super.send(bytes);
    }
  } as unknown as typeof WebSocket;
}

export interface TestClient {
  provider: CollabProvider;
  net: Net;
  idb: IDBFactory;
}

/** A browser on `url` for the seeded page: the real provider, its own fake IndexedDB, a test socket. */
export function client(
  url: string,
  s: Pick<Seeded, "userId" | "organisationId" | "pageId">,
  opts: { canEdit?: boolean; epoch?: () => number; idb?: IDBFactory; net?: Net } = {},
): TestClient {
  const idb = opts.idb ?? new IDBFactory();
  const n = opts.net ?? net();
  const provider = new CollabProvider({
    pageId: s.pageId,
    url,
    token: () => token(s, { canEdit: opts.canEdit, epoch: opts.epoch?.() ?? 0 }),
    store: indexedDbStore(idb),
    WebSocket: socketClass(n),
  });
  return { provider, net: n, idb };
}

/** Types one paragraph holding `marker`: the shape the editor's fragment has. */
export function type(doc: Y.Doc, marker: string): void {
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText(marker)]);
  doc.getXmlFragment(YDOC_FRAGMENT).push([p]);
}

/** Every paragraph's text, in order. */
export function paragraphs(doc: Y.Doc): string[] {
  return doc
    .getXmlFragment(YDOC_FRAGMENT)
    .toArray()
    .map((el) => (el as Y.XmlElement).toArray().map((t) => (t as Y.XmlText).toString()).join(""));
}

/** The page's doc rebuilt from the database alone, as the next open would. */
export async function storedDoc(pageId: string, db: Db = getDb()): Promise<Y.Doc> {
  const loaded = await loadDoc(db, pageId);
  const doc = new Y.Doc();
  if (loaded.snapshot) Y.applyUpdate(doc, loaded.snapshot);
  for (const { update } of loaded.updates) Y.applyUpdate(doc, update);
  return doc;
}

/** Whether `doc` holds everything in `update`. */
export function holds(doc: Y.Doc, update: Uint8Array): boolean {
  return Y.snapshotContainsUpdate(Y.snapshot(doc), update);
}

/** How many struct ranges the stored log (snapshot and updates) holds more than once: always 0. */
export async function duplicateStructs(pageId: string, db: Db = getDb()): Promise<number> {
  const [state] = await db.select({ snapshot: docState.snapshot }).from(docState).where(eq(docState.pageId, pageId));
  const rows = await db.select({ bytes: docUpdates.bytes }).from(docUpdates).where(eq(docUpdates.pageId, pageId));
  const ranges = new Map<number, Array<[number, number]>>();
  for (const bytes of [state?.snapshot, ...rows.map((r) => r.bytes)]) {
    if (!bytes) continue;
    for (const s of Y.decodeUpdate(bytes).structs) {
      if (!(s instanceof Y.Item || s instanceof Y.GC)) continue;
      const list = ranges.get(s.id.client) ?? [];
      list.push([s.id.clock, s.id.clock + s.length]);
      ranges.set(s.id.client, list);
    }
  }
  let dups = 0;
  for (const list of ranges.values()) {
    list.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < list.length; i++) if (list[i]![0] < list[i - 1]![1]) dups++;
  }
  return dups;
}

/** Waits until every client is connected with nothing unacknowledged. */
export async function allSaved(clients: TestClient[], ms = 20_000): Promise<void> {
  await until(() => clients.every((c) => c.provider.snapshot.status === "saved"), ms, `saved (${clients.map((c) => c.provider.snapshot.status).join(", ")})`);
}

/** The collab service in this process, on a free port, serving, with recording session hooks. */
export async function startService(opts: Partial<CollabServiceOptions> & { port?: number } = {}) {
  const hooks = recordingSessionHooks(getDb());
  const service = createCollabService({ db: getDb(), listener: pgClient(), hooks, secret: process.env.APP_SECRET!, version: "test", ...opts });
  const port = await service.listen(opts.port ?? 0, "127.0.0.1");
  service.serve();
  return { service, hooks, port, url: `ws://127.0.0.1:${port}/collab` };
}

/** Milliseconds at quantile `q` of `values`. */
export function quantile(values: number[], q: number): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! * 10) / 10 : 0;
}

const ROOT = path.resolve(__dirname, "../..");

/** The collab service as production runs it: its own process (`node --import tsx collab/server.ts`), `env` over this one's. */
export function spawnCollab(env: Record<string, string>): { child: ChildProcess; exited: Promise<void>; stderr: string[] } {
  const stderr: string[] = [];
  // One process, the server itself: the tsx CLI would run it in a child that a SIGKILL leaves behind.
  const child = spawn(process.execPath, ["--import", "tsx", "collab/server.ts"], {
    cwd: ROOT,
    env: { ...process.env, COLLAB_APP_HEALTH_URL: "", ...env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr!.on("data", (d: Buffer) => stderr.push(d.toString()));
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  return { child, exited, stderr };
}

/** Waits until the collab service on `port` answers its health check. */
export async function collabUp(port: number, ms = 30_000): Promise<void> {
  await until(
    async () => {
      try {
        return (await fetch(`http://127.0.0.1:${port}/health`)).ok;
      } catch {
        return false;
      }
    },
    ms,
    "the collab service to come up",
  );
}

/** Whether anything answers on `port`: false once a killed service is really gone. */
export async function answers(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
}
