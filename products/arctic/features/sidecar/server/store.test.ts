import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Meeting, TranscriptSegment } from "@/lib/types";
import { createTestDatabase } from "@/tests/pg";

vi.mock("server-only", () => ({}));

const testDb = await createTestDatabase();
const previousSidecarFlag = process.env.ARCTIC_SIDECAR_ENABLED;
process.env.ARCTIC_SIDECAR_ENABLED = "1";
const db = await import("@/lib/db");
await db.applySchema();
const store = await import("./store");

afterAll(async () => {
  if (previousSidecarFlag === undefined) delete process.env.ARCTIC_SIDECAR_ENABLED;
  else process.env.ARCTIC_SIDECAR_ENABLED = previousSidecarFlag;
  await testDb.drop();
});

beforeEach(async () => {
  await db.getDb()!.unsafe("delete from sidecar_sessions; delete from transcript_segments; delete from meetings;");
});

function meeting(id: string, orgId = "org_a"): Meeting {
  return {
    id,
    orgId,
    createdBy: "owner_a",
    title: "Sidecar test",
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    botId: null,
    startedAt: "2026-08-12T08:00:00.000Z",
    durationSec: 0,
    status: "in_call",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
  };
}

describe("sidecar store — Postgres tenancy and recovery", () => {
  it("refuses to create state when the distribution feature is disabled", async () => {
    await db.upsertMeeting(meeting("m_disabled"));
    process.env.ARCTIC_SIDECAR_ENABLED = "false";
    try {
      expect(
        await store.mutateSidecarSession(
          "m_disabled",
          "org_a",
          (session) => ({ ...session, status: "queued" }),
          { enabled: true },
        ),
      ).toBeNull();
      const [row] = await db.getDb()!<{ count: number }[]>`select count(*) as count from sidecar_sessions`;
      expect(row.count).toBe(0);
    } finally {
      process.env.ARCTIC_SIDECAR_ENABLED = "1";
    }
  });

  it("creates through an existing same-org meeting and hides cross-org reads", async () => {
    await db.upsertMeeting(meeting("m_tenant"));
    const created = await store.mutateSidecarSession(
      "m_tenant",
      "org_a",
      (session) => ({ ...session, status: "queued" }),
      { enabled: true },
    );
    expect(created?.status).toBe("queued");
    expect(await store.getSidecarSession("m_tenant", "org_b")).toBeNull();
    expect(await store.mutateSidecarSession("m_tenant", "org_b", (session) => session)).toBeNull();
  });

  it("normalizes corrupt persisted state rather than exposing it", async () => {
    await db.upsertMeeting(meeting("m_corrupt"));
    await store.mutateSidecarSession("m_corrupt", "org_a", (session) => session, { enabled: true });
    await db.getDb()!`
      update sidecar_sessions set state = ${'{"status":"evil","now":"not-an-array"}'} where meeting_id = ${"m_corrupt"}`;
    const session = await store.getSidecarSession("m_corrupt", "org_a");
    expect(session).toMatchObject({ version: 1, status: "idle", now: [], objections: [] });
  });

  it("CAS rejects a stale observer result without advancing state", async () => {
    await db.upsertMeeting(meeting("m_cas"));
    await store.mutateSidecarSession("m_cas", "org_a", (session) => session, {
      enabled: true,
      inputHash: "new-run",
    });
    const stale = await store.mutateSidecarSession(
      "m_cas",
      "org_a",
      (session) => ({ ...session, lastAnalyzedSeq: 99 }),
      { expectedInputHash: "old-run" },
    );
    expect(stale).toBeNull();
    expect((await store.getSidecarSession("m_cas", "org_a"))?.lastAnalyzedSeq).toBeUndefined();
  });

  it("serializes concurrent mutations of one session: no lost update", async () => {
    await db.upsertMeeting(meeting("m_race"));
    await store.mutateSidecarSession("m_race", "org_a", (session) => session, { enabled: true });
    const before = (await store.getSidecarRecord("m_race", "org_a"))!;
    await Promise.all(
      Array.from({ length: 5 }, () =>
        store.mutateSidecarSession("m_race", "org_a", (session) => session, { incrementRunCount: true }),
      ),
    );
    const after = (await store.getSidecarRecord("m_race", "org_a"))!;
    expect(after.runCount).toBe(before.runCount + 5);
    expect(after.session.revision).toBe(before.session.revision + 5);
  });

  it("recovers enabled work and meeting deletion cascades the session", async () => {
    await db.upsertMeeting(meeting("m_recover"));
    await store.mutateSidecarSession(
      "m_recover",
      "org_a",
      (session) => ({ ...session, status: "analyzing" }),
      { enabled: true },
    );
    expect((await store.listRecoverableSidecarRecords()).map((row) => row.meetingId)).toContain(
      "m_recover",
    );
    await store.mutateSidecarSession("m_recover", "org_a", (session) => ({
      ...session,
      status: "ready",
    }));
    expect((await store.listRecoverableSidecarRecords()).map((row) => row.meetingId)).toContain(
      "m_recover",
    );
    await db.deleteMeeting("m_recover", "org_a");
    expect(await store.getSidecarSession("m_recover", "org_a")).toBeNull();
  });

  it("returns a bounded per-meeting window when global seqs interleave", async () => {
    await db.upsertMeeting({ ...meeting("m_window_a"), botId: "bot_window_a" });
    await db.upsertMeeting({ ...meeting("m_window_b"), botId: "bot_window_b" });
    const segment = (id: string, text: string): TranscriptSegment => ({ id, t: 1, speaker: "A", text });
    await db.appendTranscriptSegment("bot_window_a", segment("a1", "first a"));
    for (let i = 0; i < 8; i++) {
      await db.appendTranscriptSegment("bot_window_b", segment(`b${i}`, `other ${i}`));
    }
    await db.appendTranscriptSegment("bot_window_a", segment("a2", "second a"));
    const highWater = await db.getMaxTranscriptSeq("m_window_a");
    const window = await db.listTranscriptWindow("m_window_a", highWater, 2);
    expect(window.map((item) => item.id)).toEqual(["a1", "a2"]);
    expect(window[0].seq).toBeLessThan(window[1].seq);
    expect(await db.getMeetingWorkerContextById("m_window_a")).toEqual({
      id: "m_window_a",
      orgId: "org_a",
      title: "Sidecar test",
      createdBy: "owner_a",
    });
  });
});

const SECRET = "We will pay the Acme invoice from the hidden reserve account";
const KEPT = "Launch stays on the first of March";

function insight(title: string, body: string, evidence: Array<{ segmentId: string; quote?: string }>) {
  return {
    id: `x_${title}`,
    kind: "decision",
    certainty: "detected",
    title,
    body,
    priority: "medium",
    status: "active",
    evidence,
    createdAt: "2026-08-12T08:00:00.000Z",
    updatedAt: "2026-08-12T08:00:00.000Z",
  };
}

/** A session holding every shape a redacted line can survive in. */
function quotedSession(session: import("../types").SidecarSession) {
  return {
    ...session,
    now: [
      // Model-written text citing the removed line: keep the card, lose the quote.
      insight("Confirm the payment source", "Ask who approved the funding route.", [
        { segmentId: "s_secret", quote: SECRET },
        { segmentId: "s_kept", quote: KEPT },
      ]),
    ],
    scope: {
      ...session.scope,
      decisions: [
        // Local heuristic card: its body IS the removed line (quoteOf).
        insight("Working decision", SECRET, [{ segmentId: "s_secret", quote: SECRET }]),
        insight("Launch date", KEPT, [{ segmentId: "s_kept", quote: KEPT }]),
      ],
    },
    artifacts: [
      {
        id: "sca_local",
        type: "live_prd",
        title: "Live PRD",
        content: `## Decisions so far\n\n- Working decision: ${SECRET}\n`,
        status: "ready",
        revision: 1,
        createdAt: "2026-08-12T08:00:00.000Z",
        updatedAt: "2026-08-12T08:00:00.000Z",
      },
      {
        id: "sca_clean",
        type: "estimate",
        title: "Estimate brief",
        content: "## Range\n\n- Two to four weeks.",
        status: "ready",
        revision: 1,
        createdAt: "2026-08-12T08:00:00.000Z",
        updatedAt: "2026-08-12T08:00:00.000Z",
      },
    ],
  };
}

describe("sidecar store — transcript redaction scrub", () => {
  async function seed(id: string) {
    await db.upsertMeeting({ ...meeting(id), botId: `bot_${id}`, status: "done" });
    const seg = (segId: string, text: string): TranscriptSegment => ({ id: segId, t: 1, speaker: "A", text });
    await db.appendTranscriptSegment(`bot_${id}`, seg("s_secret", SECRET));
    await db.appendTranscriptSegment(`bot_${id}`, seg("s_kept", KEPT));
    await store.mutateSidecarSession(id, "org_a", (session) => quotedSession(session) as never, {
      enabled: true,
      inputHash: "in-flight-observer",
    });
  }
  const rawState = async (id: string) =>
    (
      await db.getDb()!<{ state: string; input_hash: string | null }[]>`
        select state, input_hash from sidecar_sessions where meeting_id = ${id}`
    )[0];

  it("removes every verbatim copy of a redacted line and keeps the rest", async () => {
    await seed("m_redact");
    const before = (await store.getSidecarSession("m_redact", "org_a"))!;
    expect(await db.deleteTranscriptSegments("m_redact", ["s_secret"])).toBe(1);

    expect(await store.scrubSidecarRedactedText("m_redact", "org_a")).toBeGreaterThan(0);

    const raw = await rawState("m_redact");
    expect(raw.state).not.toContain("hidden reserve");
    const after = (await store.getSidecarSession("m_redact", "org_a"))!;
    // Model-written card stays; only the redacted line's evidence goes.
    expect(after.now).toHaveLength(1);
    expect(after.now[0].body).toBe("Ask who approved the funding route.");
    expect(after.now[0].evidence).toEqual([{ segmentId: "s_kept", quote: KEPT }]);
    // The heuristic card whose body was the line itself is gone; the other stays.
    expect(after.scope.decisions.map((i) => i.title)).toEqual(["Launch date"]);
    expect(after.scope.counts.decisions).toBe(1);
    // A draft that copied the words is dropped; an unrelated draft stays.
    expect(after.artifacts.map((a) => a.id)).toEqual(["sca_clean"]);
    expect(after.revision).toBeGreaterThan(before.revision);
    // An observer that read the transcript before the delete must not commit.
    expect(raw.input_hash).toBeNull();
    expect(
      await store.mutateSidecarSession("m_redact", "org_a", (s) => quotedSession(s) as never, {
        expectedInputHash: "in-flight-observer",
      }),
    ).toBeNull();
  });

  it("is idempotent, tenant-scoped, and a no-op without a redaction", async () => {
    await seed("m_idem");
    expect(await store.scrubSidecarRedactedText("m_idem", "org_a")).toBe(0);
    expect((await rawState("m_idem")).state).toContain("hidden reserve");
    await db.deleteTranscriptSegments("m_idem", ["s_secret"]);
    expect(await store.scrubSidecarRedactedText("m_idem", "org_b")).toBe(0);
    expect((await rawState("m_idem")).state).toContain("hidden reserve");
    expect(await store.scrubSidecarRedactedText("m_idem", "org_a")).toBeGreaterThan(0);
    expect(await store.scrubSidecarRedactedText("m_idem", "org_a")).toBe(0);
  });

  it("still scrubs after the feature flag is switched off", async () => {
    await seed("m_flag_off");
    await db.deleteTranscriptSegments("m_flag_off", ["s_secret"]);
    process.env.ARCTIC_SIDECAR_ENABLED = "false";
    try {
      expect(await store.scrubSidecarRedactedText("m_flag_off", "org_a")).toBeGreaterThan(0);
    } finally {
      process.env.ARCTIC_SIDECAR_ENABLED = "1";
    }
    expect((await rawState("m_flag_off")).state).not.toContain("hidden reserve");
  });

  it("is a no-op when the Sidecar table was never created", async () => {
    await db.getDb()!`drop table sidecar_sessions`;
    try {
      expect(await store.scrubSidecarRedactedText("m_none", "org_a")).toBe(0);
    } finally {
      await db.applySchema();
    }
  });
});
