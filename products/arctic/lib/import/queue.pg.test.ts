import { access, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "../../tests/pg";
import type { Meeting, MeetingImport } from "../types";

vi.mock("server-only", () => ({}));
process.env.AUTH_SECRET ??= "import-queue-test-secret";
const scratchRoot = await mkdtemp(join(tmpdir(), "arctic-import-queue-"));
process.env.IMPORT_DIR = scratchRoot;

const mocks = vi.hoisted(() => ({
  probe: vi.fn(),
  convert: vi.fn(),
  transcribe: vi.fn(),
  enhance: vi.fn(),
  announce: vi.fn(),
  publish: vi.fn(),
  correctionConfig: vi.fn(),
  correct: vi.fn(),
  token: vi.fn(),
  driveDownload: vi.fn(),
  saveStream: vi.fn(),
  downloadDirect: vi.fn(),
  titleAndRecap: vi.fn(),
}));

vi.mock("@codefox/shared/jobs/retry.ts", () => ({ retryDelayMs: () => 0 }));
vi.mock("../live", () => ({ publish: mocks.publish }));
vi.mock("../enhance-queue", () => ({ enqueueEnhance: mocks.enhance }));
vi.mock("../suite-events", () => ({ announceMeetingEnded: mocks.announce }));
vi.mock("../anthropic", () => ({ generateTitleAndRecap: mocks.titleAndRecap }));
vi.mock("../playground-limits", () => ({ withAiPrincipal: (_org: string, fn: () => unknown) => fn() }));
vi.mock("../corrections-config", () => ({ correctionLlmConfig: mocks.correctionConfig }));
vi.mock("../corrections-run", () => ({ runCorrectionPass: mocks.correct }));
vi.mock("./media", async (orig) => ({
  ...(await orig<typeof import("./media")>()),
  probeMedia: mocks.probe,
  convertForTranscription: mocks.convert,
}));
vi.mock("./download", async (orig) => ({
  ...(await orig<typeof import("./download")>()),
  saveStream: mocks.saveStream,
  downloadDirect: mocks.downloadDirect,
}));
vi.mock("./transcribe", () => ({
  ImportTranscribeError: class extends Error {
    constructor(message: string, readonly retryable = false) {
      super(message);
    }
  },
  transcribeImportAudio: mocks.transcribe,
}));
vi.mock("./drive", async (orig) => ({ ...(await orig<typeof import("./drive")>()), driveAccessToken: mocks.token }));
vi.mock("@codefox/shared/integrations/google-api", async (orig) => ({
  ...(await orig<typeof import("@codefox/shared/integrations/google-api")>()),
  driveDownload: mocks.driveDownload,
}));

const testDb = await createTestDatabase();
const db = await import("../db");
await db.applySchema();
const { enqueueImport, cancelImport, recoverPendingImports } = await import("./queue");
const { MediaError } = await import("./media");
const { ImportTranscribeError } = await import("./transcribe");
const { sweepScratch, uploadFilePath, meetingDir } = await import("./scratch");

afterAll(async () => {
  await testDb.drop();
  await rm(scratchRoot, { recursive: true, force: true });
});

const SPEECH = [
  { start: 0, end: 4, text: "Welcome everyone to the quarterly planning session." },
  { start: 4.5, end: 9, text: "First item is the roadmap for the next two quarters." },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.probe.mockResolvedValue({ durationSec: 125.4, hasAudio: true });
  mocks.convert.mockImplementation(async (_in: string, out: string) => writeFile(out, "flac"));
  mocks.transcribe.mockResolvedValue({ durationSec: 125.4, segments: SPEECH });
  mocks.enhance.mockResolvedValue({ id: "queued" });
  mocks.correctionConfig.mockReturnValue(null);
  mocks.titleAndRecap.mockResolvedValue({ title: "Quarterly planning", tldr: "The roadmap was reviewed." });
  mocks.token.mockResolvedValue("tok");
  mocks.driveDownload.mockResolvedValue({ body: new ReadableStream(), contentLength: 4 });
  mocks.saveStream.mockImplementation(async (_b: unknown, dest: string) => {
    await writeFile(dest, "src");
    return 3;
  });
});

let n = 0;
async function makeImport(kind: MeetingImport["kind"], over: Partial<MeetingImport> = {}): Promise<string> {
  const id = `m_queue${++n}`;
  const now = new Date().toISOString();
  const m: Meeting = {
    id,
    orgId: "org_q",
    createdBy: "u_q",
    visibility: "org",
    source: "import",
    title: "Imported",
    platform: "unknown",
    meetingUrl: "",
    botId: null,
    startedAt: "2026-02-01T10:00:00.000Z",
    durationSec: 0,
    status: "done",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
    import: { kind, state: "queued", name: "memo.m4a", requestedAt: now, updatedAt: now, ...over },
  };
  await db.upsertMeeting(m);
  if (kind === "upload" || kind === "recording") {
    await mkdir(meetingDir(id), { recursive: true });
    await writeFile(uploadFilePath(id), "bytes");
  }
  return id;
}

const exists = (p: string) => access(p).then(() => true, () => false);

/** Wait for the queue to be idle: every job has finished, including its cleanup. */
async function idle(): Promise<void> {
  const q = (globalThis as unknown as { __importQueue?: { running: Set<string>; pending: string[]; waiting: Map<string, unknown> } }).__importQueue;
  for (let i = 0; i < 400; i++) {
    if (!q || (q.running.size === 0 && q.pending.length === 0 && q.waiting.size === 0)) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("the queue never went idle");
}

async function run(id: string) {
  enqueueImport(id);
  await idle();
  return (await db.getMeetingById(id))!;
}

describe("the import queue", () => {
  it("writes the transcript, sets the length, settles notes and cleans up (upload)", async () => {
    const id = await makeImport("upload");
    const m = await run(id);
    expect(m.import).toMatchObject({ state: "done" });
    expect(m.import?.error).toBeUndefined();
    expect(m.transcript.map((s) => s.text)).toEqual(SPEECH.map((s) => s.text));
    expect(m.transcript.every((s) => s.speaker === "Speaker")).toBe(true);
    expect(m.durationSec).toBe(125);
    expect(m.callSec).toBeUndefined();
    expect(m.status).toBe("done");
    expect(mocks.enhance).toHaveBeenCalledWith(id);
    expect(mocks.announce).not.toHaveBeenCalled();
    expect(await exists(meetingDir(id))).toBe(false);
    const states = mocks.publish.mock.calls.length;
    expect(states).toBeGreaterThanOrEqual(3);
  });

  it("announces the meeting's end when there are no notes to run", async () => {
    mocks.enhance.mockResolvedValue(null);
    const id = await makeImport("upload");
    await run(id);
    expect(mocks.announce).toHaveBeenCalledWith(id);
  });

  it("runs the correction pass when it is configured, and a failure there is never fatal", async () => {
    mocks.correctionConfig.mockReturnValue({ url: "x" });
    mocks.correct.mockRejectedValue(new Error("model down"));
    const id = await makeImport("upload");
    const m = await run(id);
    expect(mocks.correct).toHaveBeenCalledWith(id);
    expect(m.import?.state).toBe("done");
    expect(mocks.enhance).toHaveBeenCalled();
  });

  it("stays transcribing while the correction pass runs, and is done only after it", async () => {
    mocks.correctionConfig.mockReturnValue({ url: "x" });
    const id = await makeImport("upload");
    let during: string | undefined;
    mocks.correct.mockImplementation(async () => {
      during = (await db.getMeetingById(id))?.import?.state;
      return { ran: true, windows: 1, accepted: 0 };
    });
    const m = await run(id);
    expect(during).toBe("transcribing");
    expect(m.import?.state).toBe("done");
  });

  it("replaces a made-up title with the generated one and seeds a tldr summary", async () => {
    const id = await makeImport("upload", { autoTitleFrom: "Imported" });
    const m = await run(id);
    expect(mocks.titleAndRecap).toHaveBeenCalledTimes(1);
    expect(m.title).toBe("Quarterly planning");
    expect(m.summary).toMatchObject({ tldr: "The roadmap was reviewed." });
    expect(m.import?.autoTitleFrom).toBeUndefined();
  });

  it("keeps a title renamed while the job ran", async () => {
    const id = await makeImport("upload", { autoTitleFrom: "Imported" });
    mocks.titleAndRecap.mockImplementation(async () => {
      const fresh = (await db.getMeetingById(id))!;
      await db.upsertMeeting({ ...fresh, title: "Renamed by hand" });
      return { title: "Quarterly planning", tldr: "The roadmap was reviewed." };
    });
    const m = await run(id);
    expect(m.title).toBe("Renamed by hand");
    expect(m.import?.state).toBe("done");
  });

  it("never asks for a generated title when the title was not made up", async () => {
    const m = await run(await makeImport("upload"));
    expect(mocks.titleAndRecap).not.toHaveBeenCalled();
    expect(m.title).toBe("Imported");
    expect(m.summary).toBeNull();
  });

  it("announces the meeting's end when queuing the notes throws", async () => {
    mocks.enhance.mockRejectedValue(new Error("queue down"));
    const id = await makeImport("upload");
    const m = await run(id);
    expect(m.import?.state).toBe("done");
    expect(mocks.announce).toHaveBeenCalledWith(id);
  });

  it("does not announce when the notes were queued", async () => {
    mocks.enhance.mockResolvedValue({ id: "queued" });
    await run(await makeImport("upload"));
    expect(mocks.enhance).toHaveBeenCalled();
    expect(mocks.announce).not.toHaveBeenCalled();
  });

  it("fails a file with no audio, keeping an upload for Retry", async () => {
    mocks.probe.mockResolvedValue({ durationSec: 30, hasAudio: false });
    const id = await makeImport("upload");
    const m = await run(id);
    expect(m.import).toMatchObject({ state: "failed" });
    expect(m.import?.error).toMatch(/no audio track/);
    expect(mocks.transcribe).not.toHaveBeenCalled();
    expect(await exists(uploadFilePath(id))).toBe(true);
    expect(await readdir(meetingDir(id))).toEqual(["upload.bin"]);
  });

  it("fails a recording over the longest one import takes", async () => {
    mocks.probe.mockResolvedValue({ durationSec: 5 * 3600 + 1, hasAudio: true });
    const m = await run(await makeImport("upload"));
    expect(m.import).toMatchObject({ state: "failed" });
    expect(m.import?.error).toMatch(/longer than 5 hours/);
    expect(mocks.convert).not.toHaveBeenCalled();
  });

  it("fails a recording with no speech", async () => {
    mocks.transcribe.mockResolvedValue({ durationSec: 10, segments: [{ start: 0, end: 1, text: "  " }] });
    const m = await run(await makeImport("upload"));
    expect(m.import).toMatchObject({ state: "failed", error: "No speech was found in this recording." });
  });

  it("retries a retryable failure once, then stops with the person's words", async () => {
    mocks.transcribe.mockRejectedValueOnce(new ImportTranscribeError("The transcription server was busy.", true));
    const id = await makeImport("upload");
    const ok = await run(id);
    expect(mocks.transcribe).toHaveBeenCalledTimes(2);
    expect(ok.import).toMatchObject({ state: "done", attempts: 1 });

    mocks.transcribe.mockReset();
    mocks.transcribe.mockRejectedValue(new ImportTranscribeError("The transcription server was busy.", true));
    const failed = await run(await makeImport("upload"));
    expect(mocks.transcribe).toHaveBeenCalledTimes(2);
    expect(failed.import).toMatchObject({ state: "failed", error: "The transcription server was busy." });
  });

  it("does not retry a failure that trying again cannot fix, and hides the raw detail", async () => {
    mocks.convert.mockRejectedValue(new MediaError("This file could not be read as audio or video."));
    const m = await run(await makeImport("upload"));
    expect(mocks.convert).toHaveBeenCalledTimes(1);
    expect(m.import?.error).toBe("This file could not be read as audio or video.");

    mocks.convert.mockImplementation(async (_in: string, out: string) => writeFile(out, "flac"));
    mocks.transcribe.mockRejectedValue(new TypeError("ECONNRESET at 10.0.0.5:8080"));
    const odd = await run(await makeImport("upload"));
    expect(odd.import?.error).toBe("The import failed. Try again in a moment.");
    expect(JSON.stringify(odd.import)).not.toContain("10.0.0.5");
  });

  it("stops when the meeting is deleted mid-job and does not bring the row back", async () => {
    const id = await makeImport("upload");
    mocks.transcribe.mockImplementation(async (_p: string, opts: { signal: AbortSignal }) => {
      await db.deleteMeeting(id, "org_q");
      cancelImport(id);
      expect(opts.signal.aborted).toBe(true);
      throw new Error("aborted");
    });
    enqueueImport(id);
    await idle();
    expect(await db.getMeetingById(id)).toBeNull();
    expect(mocks.enhance).not.toHaveBeenCalled();
    expect(await exists(meetingDir(id))).toBe(false);
  });

  it("downloads a Drive file with the person's grant, then removes the source", async () => {
    const id = await makeImport("drive", { sourceKey: "drive:FILE9", sourceUrl: "https://drive.google.com/file/d/FILE9/view" });
    const seen: string[] = [];
    mocks.probe.mockImplementation(async (p: string) => {
      seen.push(p.split("/").pop()!);
      return { durationSec: 60, hasAudio: true };
    });
    const m = await run(id);
    expect(mocks.token).toHaveBeenCalledWith("u_q");
    expect(mocks.driveDownload).toHaveBeenCalledWith("tok", "FILE9", expect.anything());
    expect(seen).toEqual(["source.bin"]);
    expect(m.import?.state).toBe("done");
    expect(await exists(meetingDir(id))).toBe(false);
  });

  it("fetches a direct link", async () => {
    mocks.downloadDirect.mockImplementation(async (_u: string, dir: string) => {
      const path = join(dir, "dl.mp3");
      await writeFile(path, "x");
      return { path, bytes: 1 };
    });
    const id = await makeImport("link", { sourceUrl: "https://files.example.com/a.mp3", sourceKey: "link:https://files.example.com/a.mp3" });
    const m = await run(id);
    expect(mocks.downloadDirect).toHaveBeenCalledWith("https://files.example.com/a.mp3", expect.any(String), expect.anything());
    expect(m.import?.state).toBe("done");
  });

  it("resumes a retried upload from its converted audio", async () => {
    const id = await makeImport("upload");
    await writeFile(join(meetingDir(id), "audio.flac"), "flac");
    await rm(uploadFilePath(id));
    const m = await run(id);
    expect(mocks.convert).not.toHaveBeenCalled();
    expect(m.import?.state).toBe("done");
  });

  it("transcribes one at a time, even with two running", async () => {
    let active = 0;
    let peak = 0;
    mocks.transcribe.mockImplementation(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 30));
      active--;
      return { durationSec: 10, segments: SPEECH };
    });
    const ids = [await makeImport("upload"), await makeImport("upload"), await makeImport("upload")];
    ids.forEach(enqueueImport);
    await idle();
    expect(peak).toBe(1);
    for (const id of ids) expect((await db.getMeetingById(id))?.import?.state).toBe("done");
  });
});

describe("boot recovery and the sweep", () => {
  it("re-enqueues what a restart left running, and fails an upload whose file is gone", async () => {
    const running = await makeImport("upload", { state: "transcribing" });
    const lost = await makeImport("upload", { state: "uploading", sizeBytes: 10, receivedBytes: 4 });
    await rm(uploadFilePath(lost));
    const waiting = await makeImport("upload", { state: "uploading", sizeBytes: 10, receivedBytes: 4 });
    await recoverPendingImports();
    await idle();
    expect((await db.getMeetingById(running))?.import?.state).toBe("done");
    expect((await db.getMeetingById(lost))?.import).toMatchObject({ state: "failed", error: "The upload was interrupted. Upload the file again." });
    expect((await db.getMeetingById(waiting))?.import?.state).toBe("uploading");
  });

  it("removes scratch directories no live import owns", async () => {
    const live = await makeImport("upload", { state: "uploading", sizeBytes: 10 });
    const orphan = "m_orphan1";
    await mkdir(meetingDir(orphan), { recursive: true });
    const later = Date.now() + 2 * 60 * 60 * 1000;
    expect(await sweepScratch(later)).toBeGreaterThanOrEqual(1);
    expect(await exists(meetingDir(orphan))).toBe(false);
    expect(await exists(meetingDir(live))).toBe(true);
  });
});
