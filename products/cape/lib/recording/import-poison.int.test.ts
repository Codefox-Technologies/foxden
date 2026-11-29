import { readFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { callEvents, interactions } from "@/lib/db/schema/engine";
import { adapterBindings } from "@/lib/db/schema/observations";
import { recordingSegments, recordings } from "@/lib/db/schema/recordings";
import { ensureProfileV } from "@/lib/engine/voicemail";
import { driverConfig } from "@/lib/driver/config";
import { callFixture } from "@/lib/test/calls";
import { importCompletedSegments } from "./import";
import { analyseImport, type ImportAnalysisInput } from "./import-worker";

/**
 * Full review I-4: one segment whose analysis throws (a pure function, so deterministically, every pass)
 * or whose worker thread dies threw out of the whole import pass. The segments after it were never reached and, once
 * the earlier ones imported, it headed every batch: no imports, no AI, no playback, no provider-copy deletion for any
 * later call — and no alert. It is now that segment's fault, on the retry-and-alert rails every other fault takes.
 */
describe("full review I-4: one recording whose analysis throws", () => {
  it("is that segment's fault (retried, then failed with an alert) and never stops the others' import", async () => {
    const f = await callFixture();
    await f.incoming("CA" + "5".repeat(32));
    const [call] = await db.select().from(interactions);
    await db.transaction(tx => ensureProfileV(tx));
    const body = readFileSync(path.join(__dirname, "__fixtures__", "stereo-talk-8k.mp3")); // 6 s, two channels, 8 kHz
    const poison = Buffer.from(body); // the same audio, as its own download: the analysis below throws on this one
    for (const n of ["1", "2"]) {
      await db.insert(recordings).values({ id: `rec_poison${n}xxxxxxx`, interactionId: call.id, profileId: "twilio-v-voicemail", mode: "auto",
        policyVersion: "t", noticeRequirement: "t", retentionClass: "t", legalHold: "no", state: "stopped" });
      await db.insert(recordingSegments).values({ id: `rsg_poison${n}xxxxxxx`, recordingId: `rec_poison${n}xxxxxxx`, profileId: "twilio-v-voicemail",
        declaredChannels: 2, channelMap: { "1": "customer", "2": "customer-hears" }, importState: "pending" });
      await db.insert(adapterBindings).values({ id: `bnd_poison${n}`, driver: driverConfig().id, ourId: `rsg_poison${n}xxxxxxx`, ourKind: "recording_segment",
        providerScope: "ACtest", providerId: `REpoison${n}` });
    }
    const config = { storageDir: await mkdtemp(path.join(tmpdir(), "cape-poison-")), attempts: 2, retryAfterSeconds: 0,
      downloadRecording: async (ref: { id: string }) => ({ status: 200, body: ref.id === "REpoison1" ? poison : body }),
      analyse: async (input: ImportAnalysisInput) => { if (input.body === poison) throw new Error("import worker exited 1 before answering"); return analyseImport(input); } };

    await importCompletedSegments(f.worker.engine, config);
    const state = async () => Object.fromEntries((await db.select().from(recordingSegments)).map(s => [s.id, s.importState]));
    expect(await state()).toEqual({ rsg_poison1xxxxxxx: "pending", rsg_poison2xxxxxxx: "imported" });
    const events = async (type: string) => (await db.select().from(callEvents)).filter(ev => ev.type === type).map(ev => ev.payload);
    expect(await events("recording.import_retry")).toEqual([expect.objectContaining({ segmentId: "rsg_poison1xxxxxxx", attempt: 1,
      faults: ["analysis_error:import worker exited 1 before answering"] })]);

    await importCompletedSegments(f.worker.engine, config);
    expect(await state()).toEqual({ rsg_poison1xxxxxxx: "failed", rsg_poison2xxxxxxx: "imported" });
    expect(await events("alert.raised")).toEqual([expect.objectContaining({ kind: "recording_import_failed", segmentId: "rsg_poison1xxxxxxx", attempts: 2 })]);
  }, 60_000);
});

/**
 * Review F1b: a segment the provider answers 404 "not ready" forever (a recording it never made available) recorded no
 * attempt, so it stayed at the head of every batch of five: five of them stopped every later import, with no alert.
 * Each not-ready answer is now an attempt, backed off and behind the segments never tried; after a bound, the segment
 * is failed with an alert, like any other import that cannot be made.
 */
describe("review F1b: segments the provider says are never ready", () => {
  async function segments() {
    const f = await callFixture();
    await f.incoming("CA" + "6".repeat(32));
    const [call] = await db.select().from(interactions);
    await db.transaction(tx => ensureProfileV(tx));
    for (const n of ["1", "2", "3", "4", "5", "6"]) {
      await db.insert(recordings).values({ id: `rec_notready${n}xxxxx`, interactionId: call.id, profileId: "twilio-v-voicemail", mode: "auto",
        policyVersion: "t", noticeRequirement: "t", retentionClass: "t", legalHold: "no", state: "stopped" });
      await db.insert(recordingSegments).values({ id: `rsg_notready${n}xxxxx`, recordingId: `rec_notready${n}xxxxx`, profileId: "twilio-v-voicemail",
        declaredChannels: 2, channelMap: { "1": "customer", "2": "customer-hears" }, importState: "pending" });
      await db.insert(adapterBindings).values({ id: `bnd_notready${n}`, driver: driverConfig().id, ourId: `rsg_notready${n}xxxxx`, ourKind: "recording_segment",
        providerScope: "ACtest", providerId: `REnotready${n}` });
    }
    const body = readFileSync(path.join(__dirname, "__fixtures__", "stereo-talk-8k.mp3"));
    const asked: string[] = [];
    // The first five are never ready at the provider; the sixth is a good file.
    const downloadRecording = async (ref: { id: string }) => { asked.push(ref.id); return ref.id === "REnotready6" ? { status: 200, body } : { status: 404, body: Buffer.alloc(0) }; };
    return { f, asked, downloadRecording, storageDir: await mkdtemp(path.join(tmpdir(), "cape-notready-")) };
  }
  const state = async () => Object.fromEntries((await db.select().from(recordingSegments)).map(s => [s.id.slice(12, 13), s.importState]));
  const events = async (type: string) => (await db.select().from(callEvents)).filter(ev => ev.type === type).map(ev => ev.payload);

  it("five never-ready segments no longer fill every batch: the next pass reaches the sixth", async () => {
    const { f, asked, downloadRecording, storageDir } = await segments();
    await importCompletedSegments(f.worker.engine, { storageDir, downloadRecording });
    expect(asked).toEqual(["REnotready1", "REnotready2", "REnotready3", "REnotready4", "REnotready5"]);
    await importCompletedSegments(f.worker.engine, { storageDir, downloadRecording });
    expect(asked.slice(5)).toEqual(["REnotready6"]); // the five wait out their back-off
    expect((await state())["6"]).toBe("imported");
    expect((await events("recording.import_not_ready")).map(p => [p.attempt, p.retryAfterSeconds])).toEqual(Array(5).fill([1, 10]));
  }, 60_000);

  it("is given up on after a bound: failed, with the import alert", async () => {
    const { f, asked, downloadRecording, storageDir } = await segments();
    const config = { storageDir, downloadRecording, notReadyAttempts: 3, notReadyRetrySeconds: 0 };
    for (let pass = 0; pass < 4; pass++) await importCompletedSegments(f.worker.engine, config);
    expect(await state()).toEqual({ 1: "failed", 2: "failed", 3: "failed", 4: "failed", 5: "failed", 6: "imported" });
    expect(asked.filter(id => id === "REnotready1")).toHaveLength(3);
    expect((await events("recording.import_failed")).filter(p => p.segmentId === "rsg_notready1xxxxx"))
      .toEqual([expect.objectContaining({ faults: ["provider_not_ready"], attempts: 3 })]);
    expect((await events("alert.raised")).filter(p => p.kind === "recording_import_failed")).toHaveLength(5);
  }, 60_000);
});
