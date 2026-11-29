import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CSRC_DEFAULT_OPTIONS,
  CSRC_EPISODE_WARMUP_V1_OPTIONS,
  createCsrcSpeaker,
  type CsrcDomObservation,
} from "./csrcSpeaker.js";
import {
  CSRC_TRACE_CLAIM_FILE,
  CSRC_TRACE_FILE,
  CSRC_TRACE_PARTIAL_FILE,
  createCsrcTopologyTrace,
  parseCsrcTopologyTrace,
  readCsrcTopologyTrace,
  reconstructCsrcTopologyTraceEvents,
  replayCsrcTopologyTrace,
} from "./csrcTrace.js";
import {
  parseMeetCsrcPacketBatch,
  type MeetCsrcPacketBatch,
  type MeetCsrcPacketGroup,
} from "./join/meetCsrcCapture.js";

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function traceDir(): string {
  const root = mkdtempSync(join(tmpdir(), "csrc-trace-test-"));
  tempRoots.push(root);
  return join(root, "csrc-topology-trace");
}

function batch(
  packets: MeetCsrcPacketGroup[],
  options: {
    documentEpoch?: string;
    frameOrigin?: string;
    seq?: number;
    observedAtMs?: number;
    droppedBatches?: number;
    droppedPackets?: number;
    pollErrors?: number;
    backpressuredPolls?: number;
  } = {},
): MeetCsrcPacketBatch {
  const receiverIds = Array.from(
    new Set(packets.map((packet) => packet.receiverId)),
  );
  if (receiverIds.length === 0) receiverIds.push("raw-receiver-empty");
  return {
    version: 1,
    documentEpoch:
      options.documentEpoch ?? "raw-document-epoch",
    frameOrigin:
      options.frameOrigin ?? "https://meet.google.com",
    topFrame: true,
    seq: options.seq ?? 1,
    observedAtMs:
      options.observedAtMs ??
      Math.max(0, ...packets.map((packet) => packet.packetAtMs)),
    timeOriginMs: 1_800_000_000_000,
    droppedBatches: options.droppedBatches ?? 0,
    droppedPackets: options.droppedPackets ?? 0,
    packets,
    health: {
      pollErrors: options.pollErrors ?? 0,
      backpressuredPolls: options.backpressuredPolls ?? 0,
    },
    receivers: receiverIds.map((receiverId) => ({
      receiverId,
      current: true,
      hasCsrcApi: true,
      successfulReads: 9,
      synchronizationSourcesCurrent: 2,
      packetGroupsEmitted: packets.filter(
        (packet) => packet.receiverId === receiverId,
      ).length,
      readErrors: 0,
    })),
  };
}

describe("CSRC topology trace privacy and lifecycle", () => {
  it("does not create or claim anything while disabled", () => {
    const dir = traceDir();
    expect(
      createCsrcTopologyTrace({ enabled: false, traceDir: dir }),
    ).toBeNull();
    expect(existsSync(dir)).toBe(false);
  });

  it("persists only aliases/relative clocks and claims exactly one call", () => {
    const dir = traceDir();
    const rawDocument = "sentinel-document-token-x91";
    const rawReceiver = "sentinel-receiver-z83";
    const rawName = "Sentinel Human Name Q72";
    const rawOrigin =
      "https://meet.google.com/sentinel-meeting-code-k64";
    const rawSource = 4_294_967_201;
    const rawRtp = 4_012_345_678;
    const rawEpoch = 1_812_345_678_999;
    const recorder = createCsrcTopologyTrace({
      enabled: true,
      traceDir: dir,
    });
    expect(recorder).not.toBeNull();

    recorder!.recordBatch(
      batch(
        [
          {
            receiverId: rawReceiver,
            timestamp: rawEpoch - 75,
            packetAtMs: rawEpoch - 75,
            rtpTimestamp: rawRtp,
            contributors: [
              { source: rawSource, audioLevel: 0.123456789 },
            ],
          },
          {
            receiverId: rawReceiver,
            timestamp: rawEpoch - 25,
            packetAtMs: rawEpoch - 25,
            rtpTimestamp: rawRtp + 960,
            contributors: [
              { source: rawSource, audioLevel: null },
            ],
          },
        ],
        {
          documentEpoch: rawDocument,
          frameOrigin: rawOrigin,
          observedAtMs: rawEpoch,
        },
      ),
    );
    recorder!.recordDom({
      t: rawEpoch + 10,
      speaker: rawName,
      strategy: "badge",
    });
    recorder!.recordQuery(rawEpoch - 100, rawEpoch + 100);
    recorder!.finish(rawEpoch + 200, {
      windowsQueried: 1,
      csrc: { lane: "warming", reason: "name-unbound" },
      participantName: rawName,
      rawDocument,
    });

    const finalPath = join(dir, CSRC_TRACE_FILE);
    const text = readFileSync(finalPath, "utf8");
    for (const sentinel of [
      rawDocument,
      rawReceiver,
      rawName,
      rawOrigin,
      String(rawSource),
      String(rawRtp),
      String(rawEpoch),
      "sentinel-meeting-code-k64",
    ]) {
      expect(text).not.toContain(sentinel);
    }
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(
      statSync(join(dir, CSRC_TRACE_CLAIM_FILE)).mode & 0o777,
    ).toBe(0o600);
    expect(statSync(finalPath).mode & 0o777).toBe(0o600);
    expect(existsSync(join(dir, CSRC_TRACE_PARTIAL_FILE))).toBe(false);
    expect(
      createCsrcTopologyTrace({ enabled: true, traceDir: dir }),
    ).toBeNull();

    const parsed = parseCsrcTopologyTrace(text);
    expect(parsed.complete).toBe(true);
    expect(parsed.finalized).toBe(true);
    expect(parsed.header.classifier).toEqual(CSRC_DEFAULT_OPTIONS);
    expect(parsed.events.map((event) => event.k)).toEqual([
      "b",
      "d",
      "q",
    ]);
    const replayed = reconstructCsrcTopologyTraceEvents(parsed);
    const replayBatch = replayed[0];
    expect(replayBatch.kind).toBe("batch");
    if (replayBatch.kind !== "batch") throw new Error("expected batch");
    expect(parseMeetCsrcPacketBatch(replayBatch.batch)).toEqual(
      replayBatch.batch,
    );
    expect(replayBatch.batch.packets[0].timestamp).toBe(0);
    expect(replayBatch.batch.packets[1].timestamp).toBe(50);
    expect(replayBatch.batch.packets[0].rtpTimestamp).toBe(0);
    expect(replayBatch.batch.packets[1].rtpTimestamp).toBe(960);
    expect(replayBatch.batch.packets[0].contributors[0]).toEqual({
      source: 1,
      audioLevel: 0.123456789,
    });
    expect(replayed[1]).toMatchObject({
      kind: "dom",
      observation: {
        speaker: "Trace participant 1",
        strategy: "badge",
      },
    });

    const legacyLines = text.trimEnd().split("\n");
    const legacyHeader = JSON.parse(legacyLines[0]) as {
      classifier: Record<string, number>;
    };
    for (const key of Object.keys(CSRC_EPISODE_WARMUP_V1_OPTIONS)) {
      delete legacyHeader.classifier[key];
    }
    legacyLines[0] = JSON.stringify(legacyHeader);
    expect(
      parseCsrcTopologyTrace(legacyLines.join("\n")).header.classifier
    ).toEqual(CSRC_DEFAULT_OPTIONS);

    const tampered = text
      .split("\n")
      .map((line, index) => {
        if (!line || index !== 1) return line;
        return JSON.stringify({
          ...JSON.parse(line),
          participantName: rawName,
        });
      })
      .join("\n");
    expect(() =>
      parseCsrcTopologyTrace(tampered),
    ).toThrow(/invalid/i);

    renameSync(finalPath, join(dir, CSRC_TRACE_PARTIAL_FILE));
    expect(() => readCsrcTopologyTrace(dir)).toThrow(/partial/i);
    const partial = readCsrcTopologyTrace(dir, {
      allowIncomplete: true,
    });
    expect(partial).toMatchObject({
      finalized: false,
      complete: false,
    });
    expect(() => replayCsrcTopologyTrace(partial)).toThrow(
      /incomplete/i,
    );
  });
});

describe("CSRC topology trace replay", () => {
  it("preserves cross-receiver equality while scoping aliases per document", () => {
    const dir = traceDir();
    const recorder = createCsrcTopologyTrace({
      enabled: true,
      traceDir: dir,
    })!;
    const sharedRawSource = 3_987_654_321;
    recorder.recordBatch(
      batch(
        [
          {
            receiverId: "raw-r-a",
            timestamp: 8_000.25,
            packetAtMs: 10_000.25,
            rtpTimestamp: 3_000_000_000,
            contributors: [
              { source: sharedRawSource, audioLevel: 0.3 },
            ],
          },
          {
            receiverId: "raw-r-b",
            timestamp: 8_000.25,
            packetAtMs: 10_000.25,
            rtpTimestamp: 3_000_000_000,
            contributors: [
              { source: sharedRawSource, audioLevel: 0.3 },
            ],
          },
        ],
        {
          documentEpoch: "raw-doc-a",
          observedAtMs: 10_001,
        },
      ),
    );
    recorder.recordBatch(
      batch(
        [
          {
            receiverId: "raw-r-b",
            timestamp: 99_000,
            packetAtMs: 10_100,
            rtpTimestamp: 111_000,
            contributors: [
              { source: sharedRawSource, audioLevel: 0.4 },
            ],
          },
        ],
        {
          documentEpoch: "raw-doc-b",
          observedAtMs: 10_101,
        },
      ),
    );
    recorder.finish(10_200);

    const replayed = reconstructCsrcTopologyTraceEvents(
      readCsrcTopologyTrace(dir),
    );
    const batches = replayed.filter(
      (event) => event.kind === "batch",
    );
    expect(batches).toHaveLength(2);
    if (
      batches[0]?.kind !== "batch" ||
      batches[1]?.kind !== "batch"
    ) {
      throw new Error("expected batches");
    }
    expect(batches[0].batch.packets).toMatchObject([
      {
        receiverId: "trace-d1-r1",
        timestamp: 0,
        rtpTimestamp: 0,
        contributors: [{ source: 1 }],
      },
      {
        receiverId: "trace-d1-r2",
        timestamp: 0,
        rtpTimestamp: 0,
        contributors: [{ source: 1 }],
      },
    ]);
    expect(batches[1].batch).toMatchObject({
      documentEpoch: "trace-document-2",
      packets: [
        {
          receiverId: "trace-d2-r1",
          timestamp: 0,
          rtpTimestamp: 0,
          contributors: [{ source: 1 }],
        },
      ],
    });
  });

  it("reproduces classifier diagnostics and query decisions", () => {
    const dir = traceDir();
    const recorder = createCsrcTopologyTrace({
      enabled: true,
      traceDir: dir,
    })!;
    const direct = createCsrcSpeaker();
    const shared = 4_100_000_001;
    const alice = 4_100_000_011;
    const bob = 4_100_000_022;
    const packets: MeetCsrcPacketGroup[] = [];
    for (let index = 0; index < 25; index += 1) {
      const t = 1_000 + index * 50;
      packets.push({
        receiverId: "private-receiver-a",
        timestamp: 30_000 + index,
        packetAtMs: t,
        rtpTimestamp: 90_000 + index * 960,
        contributors: [
          { source: shared, audioLevel: 0.25 },
          { source: alice, audioLevel: 0.25 },
        ],
      });
    }
    for (let index = 0; index < 25; index += 1) {
      const t = 3_000 + index * 50;
      packets.push({
        receiverId: "private-receiver-b",
        timestamp: 50_000 + index,
        packetAtMs: t,
        rtpTimestamp: 190_000 + index * 960,
        contributors: [
          { source: shared, audioLevel: 0.4 },
          { source: bob, audioLevel: 0.4 },
        ],
      });
    }
    const topologyBatch = batch(packets, {
      documentEpoch: "private-document",
      observedAtMs: 4_250,
    });
    recorder.recordBatch(topologyBatch);
    direct.ingest(topologyBatch);

    const observations: CsrcDomObservation[] = [
      { t: 1_000, speaker: "Alice Raw", strategy: "badge" },
      { t: 1_050, speaker: "Alice Raw", strategy: "badge" },
      { t: 1_100, speaker: "Alice Raw", strategy: "badge" },
      { t: 3_000, speaker: "Bob Raw", strategy: "badge" },
      { t: 3_050, speaker: "Bob Raw", strategy: "badge" },
      { t: 3_100, speaker: "Bob Raw", strategy: "badge" },
    ];
    for (const observation of observations) {
      recorder.recordDom(observation);
      direct.observeDom(observation);
    }

    const windows = [
      [990, 1_200],
      [2_990, 3_200],
    ] as const;
    const directQueries = windows.map(([startMs, endMs]) => {
      recorder.recordQuery(startMs, endMs);
      return direct.attributionBetween(startMs, endMs);
    });
    const directDiagnostics = direct.diagnostics(5_000);
    recorder.finish(5_000, { csrc: directDiagnostics });

    const parsed = readCsrcTopologyTrace(dir);
    const replay = replayCsrcTopologyTrace(parsed);
    expect(replay.complete).toBe(true);
    expect(replay.diagnostics).toEqual(directDiagnostics);
    expect(replay.queries).toHaveLength(2);
    for (let index = 0; index < replay.queries.length; index += 1) {
      expect(replay.queries[index].attribution).toMatchObject({
        lane: directQueries[index]?.lane,
        confidence: directQueries[index]?.confidence,
      });
      expect(replay.queries[index].attribution?.speaker).toBe(
        `Trace participant ${index + 1}`,
      );
    }
    expect(replay.diagnostics).toMatchObject({
      lane: "csrc",
      reason: "ready",
      sharedSources: 1,
      boundSources: 2,
    });
  });

  it("keeps an exact whole-event prefix and rejects truncated replay", () => {
    const dir = traceDir();
    const recorder = createCsrcTopologyTrace({
      enabled: true,
      traceDir: dir,
      maxEvents: 1,
    })!;
    recorder.recordBatch(
      batch([], { observedAtMs: 1_000, seq: 1 }),
    );
    recorder.recordBatch(
      batch([], { observedAtMs: 1_250, seq: 2 }),
    );
    recorder.finish(1_500);
    const textBefore = readFileSync(join(dir, CSRC_TRACE_FILE), "utf8");
    recorder.finish(2_000);
    expect(readFileSync(join(dir, CSRC_TRACE_FILE), "utf8")).toBe(
      textBefore,
    );

    expect(() => parseCsrcTopologyTrace(textBefore)).toThrow(
      /incomplete/i,
    );
    const parsed = parseCsrcTopologyTrace(textBefore, {
      allowIncomplete: true,
    });
    expect(parsed.events).toHaveLength(1);
    expect(parsed.footer).toMatchObject({
      complete: false,
      reason: "events",
      counts: {
        events: 1,
        omittedEvents: 1,
      },
    });
    expect(() => replayCsrcTopologyTrace(parsed)).toThrow(
      /incomplete/i,
    );
    expect(
      replayCsrcTopologyTrace(parsed, {}, { allowIncomplete: true })
        .complete,
    ).toBe(false);
  });

  it("marks duration, source-cardinality, and byte ceilings explicitly", () => {
    const durationDir = traceDir();
    const duration = createCsrcTopologyTrace({
      enabled: true,
      traceDir: durationDir,
      maxDurationMs: 1,
    })!;
    duration.recordQuery(1_000, 1_000);
    duration.recordQuery(1_000, 1_010);
    duration.finish(1_010);
    expect(
      readCsrcTopologyTrace(durationDir, {
        allowIncomplete: true,
      }).footer,
    ).toMatchObject({ complete: false, reason: "duration" });

    const sourcesDir = traceDir();
    const sources = createCsrcTopologyTrace({
      enabled: true,
      traceDir: sourcesDir,
      maxSourcesPerDocument: 1,
    })!;
    sources.recordBatch(
      batch([
        {
          receiverId: "r",
          timestamp: 1,
          packetAtMs: 1,
          rtpTimestamp: 1,
          contributors: [
            { source: 1, audioLevel: 0.2 },
            { source: 2, audioLevel: 0.2 },
          ],
        },
      ]),
    );
    sources.finish(2);
    expect(
      readCsrcTopologyTrace(sourcesDir, {
        allowIncomplete: true,
      }).footer,
    ).toMatchObject({ complete: false, reason: "sources" });

    const bytesDir = traceDir();
    const bytes = createCsrcTopologyTrace({
      enabled: true,
      traceDir: bytesDir,
      maxBytes: 16 * 1024,
    })!;
    const manyPackets = Array.from({ length: 180 }, (_, index) => ({
      receiverId: "r",
      timestamp: index,
      packetAtMs: index,
      rtpTimestamp: index,
      contributors: [
        { source: 1, audioLevel: 0.123456789012345 },
        { source: 2, audioLevel: 0.987654321098765 },
      ],
    }));
    bytes.recordBatch(batch(manyPackets, { observedAtMs: 180 }));
    bytes.finish(181);
    const byteTrace = readCsrcTopologyTrace(bytesDir, {
      allowIncomplete: true,
    });
    expect(byteTrace.events).toHaveLength(0);
    expect(byteTrace.footer).toMatchObject({
      complete: false,
      reason: "bytes",
    });
    expect(statSync(join(bytesDir, CSRC_TRACE_FILE)).size).toBeLessThanOrEqual(
      16 * 1024,
    );
  });

  it("enforces elapsed wall time even when event clocks do not advance", () => {
    const dir = traceDir();
    let now = 10_000;
    const recorder = createCsrcTopologyTrace({
      enabled: true,
      traceDir: dir,
      maxDurationMs: 5,
      now: () => now,
    })!;
    recorder.recordQuery(1_000, 1_000);
    now += 10;
    recorder.finish(1_000);
    expect(
      readCsrcTopologyTrace(dir, {
        allowIncomplete: true,
      }).footer,
    ).toMatchObject({
      complete: false,
      reason: "duration",
    });
  });
});
