import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canonicalEventBytes, genesisHash, hashEvent } from "@/lib/audit/log";
import { presentedStateHash } from "@/lib/documents/presented-state";
import { startMockTsa } from "@/lib/test/mock-tsa";
import { requestTimestamp } from "./tsa";
import type { ChainExport } from "./verify";
import { verifyChainExport } from "./verify-export";

/**
 * The offline verifier, exercised the way a third party would: a chain
 * export as JSON, no database, no instance. This file imports NOTHING
 * DB-bound — if that ever changes, these tests stop running without a
 * DATABASE_URL and the CLI's whole promise goes with them.
 */

const DOC_ID = "doc_offline";
const SOURCE_SHA = createHash("sha256").update("source.pdf").digest("hex");

/** Append one event to a growing export, hashing it exactly as the server does. */
function append(
  events: ChainExport["events"],
  documentId: string,
  type: string,
  payload: Record<string, unknown>,
  presented: string | null,
): void {
  const seq = events.length + 1;
  const prevHash = events.length === 0 ? genesisHash(documentId) : events[events.length - 1].eventHash;
  const ts = new Date(Date.UTC(2026, 0, 1, 0, seq)).toISOString();
  const record = {
    documentId, seq, type, ts,
    actorName: "Ada Lovelace", actorEmail: "ada@example.com",
    authMethod: "email_link", ip: "203.0.113.7", userAgent: "curl/8",
    presentedStateHash: presented,
    payload,
  };
  const bytes = canonicalEventBytes(record);
  events.push({
    seq, type, ts,
    actorName: record.actorName, actorEmail: record.actorEmail,
    canonicalBytes: bytes.toString("base64"),
    prevHash,
    eventHash: hashEvent(prevHash, bytes),
  });
}

let fixture: ChainExport;
let mock: Awaited<ReturnType<typeof startMockTsa>>;

/** Deep copy so each test mutates its own export. */
const copy = (): ChainExport => JSON.parse(JSON.stringify(fixture)) as ChainExport;

beforeAll(async () => {
  const events: ChainExport["events"] = [];
  append(events, DOC_ID, "created", { kind: "document" }, null);
  append(
    events,
    DOC_ID,
    "field_completed",
    { recipientId: "rcp_1", fieldId: "fld_1", fieldType: "name", value: "Ada Lovelace" },
    presentedStateHash(SOURCE_SHA, { fld_1: "Ada Lovelace" }),
  );
  append(
    events,
    DOC_ID,
    "recipient_completed",
    { recipientId: "rcp_1", finishTextVersion: 1 },
    presentedStateHash(SOURCE_SHA, { fld_1: "Ada Lovelace" }),
  );
  append(events, DOC_ID, "completed", {}, null);

  mock = await startMockTsa();
  const head = events[events.length - 1];
  const digest = createHash("sha256").update(Buffer.from(head.eventHash, "hex")).digest();
  const { tst, tsaUrl } = await requestTimestamp(digest, [mock.url]);

  fixture = {
    documentId: DOC_ID,
    genesisHash: genesisHash(DOC_ID),
    sourceSha256: SOURCE_SHA,
    digestRecipe: "anchor TST messageImprint = SHA-256 over the raw bytes of hex-decoded headHash",
    chainOk: true,
    presentedStateOk: true,
    events,
    anchors: [
      {
        seq: head.seq,
        headHash: head.eventHash,
        tsaUrl,
        tst: tst.toString("base64"),
        createdAt: new Date().toISOString(),
      },
    ],
  };
});

afterAll(async () => {
  await mock.close();
});

describe("verifyChainExport", () => {
  it("verifies a well-formed export: chain, presented state and RFC 3161 anchor", async () => {
    const r = await verifyChainExport(copy());
    expect(r.chain).toEqual({ ok: true });
    expect(r.presentedState).toEqual({ ok: true, checked: 2 });
    expect(r.anchors).toHaveLength(1);
    expect(r.anchors[0].failures).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.eventCount).toBe(4);
  });

  it("detects a tampered event and reports its seq", async () => {
    const x = copy();
    const bytes = Buffer.from(x.events[1].canonicalBytes, "base64");
    const record = JSON.parse(bytes.toString("utf8"));
    record.payload.value = "Grace Hopper"; // rewrite the evidence, keep the hashes
    x.events[1].canonicalBytes = canonicalEventBytes(record).toString("base64");

    const r = await verifyChainExport(x);
    expect(r.ok).toBe(false);
    expect(r.chain).toMatchObject({ ok: false, seq: 2 });
    expect(r.chain.ok === false && r.chain.reason).toContain("eventHash");
  });

  it("detects an exported column that disagrees with the hashed bytes", async () => {
    const x = copy();
    x.events[2].actorEmail = "mallory@example.com";
    const r = await verifyChainExport(x);
    expect(r.chain).toMatchObject({ ok: false, seq: 3, reason: expect.stringContaining("columns") });
  });

  it("detects a substituted source document — the chain stays intact, the presented state does not", async () => {
    const x = copy();
    x.sourceSha256 = createHash("sha256").update("other.pdf").digest("hex");
    const r = await verifyChainExport(x);
    expect(r.chain).toEqual({ ok: true });
    expect(r.presentedState).toMatchObject({ ok: false, seq: 2 });
    expect(r.ok).toBe(false);
  });

  it("rejects an anchor whose token does not stamp the head it claims", async () => {
    const x = copy();
    x.anchors[0].seq = 3;
    x.anchors[0].headHash = x.events[2].eventHash;
    const r = await verifyChainExport(x);
    expect(r.anchors[0].ok).toBe(false);
    expect(r.anchors[0].failures.join()).toContain("message-imprint");
    expect(r.ok).toBe(false);
  });
});
