import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Meeting } from "./types";

vi.mock("server-only", () => ({}));
vi.mock("./db", () => ({
  getMeetingById: vi.fn(),
  listMeetings: vi.fn(async () => []),
  listPendingEnhancementIds: vi.fn(async () => []),
  upsertMeeting: vi.fn(async (m: Meeting) => m),
}));
vi.mock("./anthropic", () => ({
  enhanceMeeting: vi.fn(),
  enhanceNotes: vi.fn(),
  resolveSpeakers: vi.fn(async () => ({})),
}));
vi.mock("./live", () => ({ publish: vi.fn() }));
vi.mock("./glossary-store", () => ({ glossaryEntries: vi.fn(async () => []) }));
vi.mock("./crm-notify", () => ({ notifyCrm: vi.fn(async () => {}) }));
vi.mock("./recap-email", () => ({ sendMeetingRecaps: vi.fn(async () => ({ sent: 0, skipped: 0, failed: 0 })) }));

const db = vi.mocked(await import("./db"));
const ai = vi.mocked(await import("./anthropic"));
const live = vi.mocked(await import("./live"));
const crm = vi.mocked(await import("./crm-notify"));
const glossaryStore = vi.mocked(await import("./glossary-store"));
const { enqueueEnhance, recoverPendingEnhancements } = await import("./enhance-queue");
const { noteTemplate } = await import("./note-templates");

const RESULT = {
  enhancedNotes: "## Enhanced",
  summary: { tldr: "t", decisions: [], actionItems: [], topics: [] },
};

function mtg(over: Partial<Meeting> = {}): Meeting {
  return {
    id: "m_000000000001",
    orgId: "org_1",
    title: "Sync",
    kind: "meeting",
    platform: "meet",
    meetingUrl: "https://meet.google.com/abc",
    botId: null,
    startedAt: "2026-07-28T09:00:00.000Z",
    durationSec: 0,
    status: "done",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [
      { id: "s1", t: 0, speaker: "Speaker 1", text: "We talked through the rollout plan. ".repeat(10) },
    ],
    ...over,
  } as Meeting;
}

/** All meetings written by the module, in order. */
function writes(): Meeting[] {
  return db.upsertMeeting.mock.calls.map((c) => c[0]);
}

beforeEach(() => {
  vi.clearAllMocks();
  delete (globalThis as { __enhanceQueue?: unknown }).__enhanceQueue;
  db.getMeetingById.mockResolvedValue(mtg());
  ai.enhanceMeeting.mockResolvedValue(RESULT);
  ai.resolveSpeakers.mockResolvedValue({});
  glossaryStore.glossaryEntries.mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("enqueueEnhance — happy path", () => {
  it("persists queued → running → done-with-results, publishing each step", async () => {
    const queued = await enqueueEnhance("m_000000000001");
    expect(queued?.enhancement?.state).toBe("queued");

    await vi.waitFor(() => {
      const final = writes().at(-1)!;
      expect(final.enhancedNotes).toBe("## Enhanced");
    });
    const states = writes().map((m) => m.enhancement?.state);
    expect(states).toEqual(["queued", "running", undefined]);
    const final = writes().at(-1)!;
    expect(final.summary?.tldr).toBe("t");
    expect(final.enhancement).toBeUndefined();
    expect(live.publish).toHaveBeenCalledTimes(3);
  });

  it("passes the org glossary to the model, and spells the notes and recap with it", async () => {
    const glossary = [{ term: "Codefox", soundsLike: ["code fox"], note: null }];
    glossaryStore.glossaryEntries.mockResolvedValue(glossary);
    ai.enhanceMeeting.mockResolvedValue({
      enhancedNotes: "## code fox rollout\n- See https://x.test/code-fox",
      summary: {
        tldr: "Code fox ships",
        decisions: [],
        actionItems: [{ id: "a_1", text: "tell code fox", done: false }],
        topics: [],
      },
    });

    await enqueueEnhance("m_000000000001");
    await vi.waitFor(() => expect(writes().at(-1)!.enhancedNotes).toContain("Codefox"));

    expect(glossaryStore.glossaryEntries).toHaveBeenCalledWith("org_1");
    // The glossary, then the meeting's start for the recap's dates.
    expect(ai.enhanceMeeting.mock.calls[0].slice(-2)).toEqual([glossary, "2026-07-28T09:00:00.000Z"]);
    const final = writes().at(-1)!;
    expect(final.enhancedNotes).toBe("## Codefox rollout\n- See https://x.test/code-fox");
    expect(final.summary?.tldr).toBe("Codefox ships");
    expect(final.summary?.actionItems[0]).toMatchObject({ id: "a_1", text: "tell Codefox" });
  });

  it("is idempotent while a job is queued or running", async () => {
    // Hold the job open so the second enqueue races a live one.
    let release!: () => void;
    ai.enhanceMeeting.mockReturnValue(
      new Promise((r) => {
        release = () => r(RESULT);
      }),
    );
    await enqueueEnhance("m_000000000001");
    await vi.waitFor(() => expect(ai.enhanceMeeting).toHaveBeenCalledTimes(1));

    await enqueueEnhance("m_000000000001");
    release();
    await vi.waitFor(() => expect(writes().at(-1)!.enhancedNotes).toBe("## Enhanced"));
    expect(ai.enhanceMeeting).toHaveBeenCalledTimes(1);
  });

  it("skips meetings with a trivial transcript", async () => {
    db.getMeetingById.mockResolvedValue(
      mtg({ transcript: [{ id: "s1", t: 0, speaker: "A", text: "Hey." }] }),
    );
    const out = await enqueueEnhance("m_000000000001");
    expect(out).toBeNull();
    expect(db.upsertMeeting).not.toHaveBeenCalled();
  });
});

describe("enqueueEnhance — failure path", () => {
  it("retries once, then persists a failed state with a friendly error", async () => {
    ai.enhanceMeeting.mockRejectedValue(new Error("admin_403:subscription_required"));

    await enqueueEnhance("m_000000000001");

    await vi.waitFor(() => {
      expect(writes().at(-1)!.enhancement?.state).toBe("failed");
    });
    expect(ai.enhanceMeeting).toHaveBeenCalledTimes(2);
    expect(writes().at(-1)!.enhancement?.error).toMatch(/account issue/i);
  });

  it("says Codefox Admin's refusal in its words and links Admin → Usage from the suite origin", async () => {
    const saved = process.env.CODEFOX_AUTH_ORIGIN;
    process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.test";
    try {
      ai.enhanceMeeting.mockRejectedValue(new Error("admin_429:monthly_spend_limit_exceeded"));

      await enqueueEnhance("m_000000000001");

      await vi.waitFor(() => expect(writes().at(-1)!.enhancement?.state).toBe("failed"));
      const failed = writes().at(-1)!.enhancement!;
      expect(failed.error).toMatch(/spend limit for Arctic is reached.*Codefox Admin → Usage/);
      expect(failed.adminUsageUrl).toBe("https://admin.example.test/usage");
    } finally {
      if (saved === undefined) delete process.env.CODEFOX_AUTH_ORIGIN;
      else process.env.CODEFOX_AUTH_ORIGIN = saved;
    }
  });

  it("links nowhere when the failure is not Admin refusing", async () => {
    ai.enhanceMeeting.mockRejectedValue(new Error("admin_502:upstream_timeout"));

    await enqueueEnhance("m_000000000001");

    await vi.waitFor(() => expect(writes().at(-1)!.enhancement?.state).toBe("failed"));
    expect(writes().at(-1)!.enhancement!.adminUsageUrl).toBeUndefined();
  });

  it("recovers with a success on the retry", async () => {
    ai.enhanceMeeting.mockRejectedValueOnce(new Error("admin_500")).mockResolvedValue(RESULT);

    await enqueueEnhance("m_000000000001");

    await vi.waitFor(() => expect(writes().at(-1)!.enhancedNotes).toBe("## Enhanced"));
    expect(ai.enhanceMeeting).toHaveBeenCalledTimes(2);
  });
});

describe("recoverPendingEnhancements", () => {
  it("re-enqueues meetings a dead process left queued or running", async () => {
    db.listPendingEnhancementIds.mockResolvedValue(["m_000000000001"]);

    await recoverPendingEnhancements();

    await vi.waitFor(() => expect(writes().at(-1)!.enhancedNotes).toBe("## Enhanced"));
  });
});

describe("speaker seeding", () => {
  it("resolves speakers before the notes and hands the notes the merged names", async () => {
    const order: string[] = [];
    ai.resolveSpeakers.mockImplementation(async () => {
      order.push("speakers");
      return { "Speaker 1": "Zoltan (AI)", "Speaker 2": "Alex (AI)" };
    });
    ai.enhanceMeeting.mockImplementation(async () => {
      order.push("notes");
      return RESULT;
    });
    db.getMeetingById.mockResolvedValue(mtg({ speakerNames: { "Speaker 1": "Zoltan (edited)" } }));

    await enqueueEnhance("m_000000000001");

    await vi.waitFor(() => expect(writes().at(-1)!.enhancedNotes).toBe("## Enhanced"));
    expect(order).toEqual(["speakers", "notes"]);
    // The notes see what the page will show: a user's rename beats the seed.
    expect(ai.enhanceMeeting.mock.calls[0][5]).toEqual({
      "Speaker 1": "Zoltan (edited)",
      "Speaker 2": "Alex (AI)",
    });
  });

  it("still writes the notes when speaker resolution fails", async () => {
    ai.resolveSpeakers.mockRejectedValue(new Error("admin_500"));
    db.getMeetingById.mockResolvedValue(mtg({ speakerNames: { "Speaker 1": "Zoltan (edited)" } }));

    await enqueueEnhance("m_000000000001");

    await vi.waitFor(() => expect(writes().at(-1)!.enhancedNotes).toBe("## Enhanced"));
    expect(ai.enhanceMeeting).toHaveBeenCalledTimes(1);
    expect(ai.enhanceMeeting.mock.calls[0][5]).toEqual({ "Speaker 1": "Zoltan (edited)" });
    expect(writes().at(-1)!.enhancement).toBeUndefined();
    expect(writes().at(-1)!.speakerNames).toEqual({ "Speaker 1": "Zoltan (edited)" });
  });

  it("merges AI-seeded names under existing user edits", async () => {
    ai.resolveSpeakers.mockResolvedValue({ "Speaker 1": "Zoltan (AI)", "Speaker 2": "Alex (AI)" });
    db.getMeetingById.mockResolvedValue(mtg({ speakerNames: { "Speaker 1": "Zoltan (edited)" } }));

    await enqueueEnhance("m_000000000001");

    await vi.waitFor(() => {
      expect(writes().at(-1)!.speakerNames).toEqual({
        "Speaker 1": "Zoltan (edited)",
        "Speaker 2": "Alex (AI)",
      });
    });
  });
});

/** The store as the queue sees it: every read returns the last write. */
function storeHolding(first: Meeting): { current: () => Meeting; set: (m: Meeting) => void } {
  let current = first;
  db.getMeetingById.mockImplementation(async () => current);
  db.upsertMeeting.mockImplementation(async (m: Meeting) => (current = m));
  return { current: () => current, set: (m) => (current = m) };
}

const SUMMARIZED = {
  enhancedNotes: "## Old notes",
  summary: {
    tldr: "kept",
    decisions: ["d"],
    actionItems: [
      { id: "ai_0", text: "Ship it", done: true },
      { id: "ai_1", text: "Write it up", done: false },
    ],
    topics: [],
  },
};

describe("note templates: a notes-only re-run", () => {
  it("rewrites the notes in the template and keeps the summary, its ticks and the CRM's copy", async () => {
    const store = storeHolding(mtg(SUMMARIZED));
    ai.enhanceNotes.mockImplementation(async () => {
      // A tick lands while the job runs: the re-read keeps it.
      const m = store.current();
      store.set({ ...m, summary: { ...m.summary!, actionItems: m.summary!.actionItems.map((a) => ({ ...a, done: true })) } });
      return "## By person\n- Ana: shipped";
    });

    const queued = await enqueueEnhance("m_000000000001", { templateId: "standup", notesOnly: true });
    expect(queued?.templateId).toBe("standup");
    expect(queued?.enhancement).toMatchObject({ state: "queued", scope: "notes" });

    await vi.waitFor(() => expect(store.current().enhancement).toBeUndefined());
    const done = store.current();
    expect(done.enhancedNotes).toBe("## By person\n- Ana: shipped");
    expect(done.summary?.tldr).toBe("kept");
    expect(done.summary?.actionItems.map((a) => a.done)).toEqual([true, true]);
    expect(done.templateId).toBe("standup");
    expect(ai.enhanceNotes.mock.calls[0][6]).toBe(noteTemplate("standup"));
    expect(ai.enhanceMeeting).not.toHaveBeenCalled();
    expect(ai.resolveSpeakers).not.toHaveBeenCalled();
    expect(crm.notifyCrm).not.toHaveBeenCalled();
  });

  it("is a full run, template included, while there is no summary to keep", async () => {
    const store = storeHolding(mtg());
    const queued = await enqueueEnhance("m_000000000001", { templateId: "interview", notesOnly: true });
    expect(queued?.enhancement?.scope).toBeUndefined();

    await vi.waitFor(() => expect(store.current().enhancedNotes).toBe("## Enhanced"));
    expect(ai.enhanceMeeting.mock.calls[0][6]).toBe(noteTemplate("interview"));
    expect(ai.enhanceNotes).not.toHaveBeenCalled();
    expect(store.current().summary?.tldr).toBe("t");
    expect(crm.notifyCrm).toHaveBeenCalledTimes(1);
  });

  it("stays notes-only through the retry", async () => {
    const store = storeHolding(mtg(SUMMARIZED));
    ai.enhanceNotes.mockRejectedValueOnce(new Error("admin_500")).mockResolvedValue("## Rewritten");

    await enqueueEnhance("m_000000000001", { templateId: "standup", notesOnly: true });

    await vi.waitFor(() => expect(store.current().enhancedNotes).toBe("## Rewritten"));
    expect(ai.enhanceNotes).toHaveBeenCalledTimes(2);
    expect(ai.enhanceMeeting).not.toHaveBeenCalled();
    expect(store.current().summary?.tldr).toBe("kept");
  });

  it("stays notes-only through a restart", async () => {
    const store = storeHolding(
      mtg({
        ...SUMMARIZED,
        templateId: "standup",
        enhancement: { state: "running", scope: "notes", updatedAt: "2026-10-08T09:00:00.000Z" },
      }),
    );
    ai.enhanceNotes.mockResolvedValue("## Rewritten");
    db.listPendingEnhancementIds.mockResolvedValue(["m_000000000001"]);

    await recoverPendingEnhancements();

    await vi.waitFor(() => expect(store.current().enhancedNotes).toBe("## Rewritten"));
    expect(ai.enhanceMeeting).not.toHaveBeenCalled();
    expect(store.current().summary?.tldr).toBe("kept");
  });

  it("leaves a queued job's template alone", async () => {
    let release!: () => void;
    ai.enhanceMeeting.mockReturnValue(new Promise((r) => (release = () => r(RESULT))));
    const store = storeHolding(mtg());
    await enqueueEnhance("m_000000000001", { templateId: "standup" });
    await vi.waitFor(() => expect(ai.enhanceMeeting).toHaveBeenCalledTimes(1));

    await enqueueEnhance("m_000000000001", { templateId: "interview" });
    expect(store.current().templateId).toBe("standup");
    release();
    await vi.waitFor(() => expect(store.current().enhancement).toBeUndefined());
    expect(store.current().templateId).toBe("standup");
  });
});

describe("action items: a full re-run", () => {
  it("keeps the ticks, positional ones included, and leaves removed items out", async () => {
    const { actionItemId, assignActionItemIds, withRemovedActionItem } = await import("./action-items");
    // SUMMARIZED's items have positional ids (ai_0 ticked); the owner removed one item.
    const removed = { id: "ai_9", text: "Pay the invoice", done: false };
    const store = storeHolding(mtg({ ...SUMMARIZED, summary: withRemovedActionItem(SUMMARIZED.summary, removed) }));
    ai.enhanceMeeting.mockImplementation(async () => {
      // A tick lands while the job runs: the re-read keeps it.
      const m = store.current();
      store.set({
        ...m,
        summary: { ...m.summary!, actionItems: m.summary!.actionItems.map((a) => (a.id === "ai_1" ? { ...a, done: true } : a)) },
      });
      return {
        enhancedNotes: "## Re-run",
        summary: {
          tldr: "new",
          decisions: [],
          topics: [],
          actionItems: assignActionItemIds([
            { text: "Book legal" },
            { text: "ship it." },
            { text: "pay the invoice" },
            { text: "Write it up" },
          ]),
        },
      };
    });

    await enqueueEnhance("m_000000000001");

    await vi.waitFor(() => expect(store.current().enhancedNotes).toBe("## Re-run"));
    const summary = store.current().summary!;
    expect(summary.tldr).toBe("new");
    expect(summary.actionItems.map((a) => [a.id, a.text, a.done])).toEqual([
      [actionItemId("Book legal"), "Book legal", false],
      [actionItemId("Ship it"), "ship it.", true],
      [actionItemId("Write it up"), "Write it up", true],
    ]);
    expect(summary.removedActionItemIds).toEqual([actionItemId("Pay the invoice")]);
    expect(crm.notifyCrm).toHaveBeenCalledTimes(1);
  });
});

describe("note templates: series inheritance", () => {
  const OWNER = "usr_owner";
  const prior = (id: string, startedAt: string, over: Partial<Meeting> = {}) =>
    mtg({ id, startedAt, createdBy: OWNER, ...over });

  it("takes the newest template the same owner used earlier in the series, and records it", async () => {
    const store = storeHolding(mtg({ createdBy: OWNER }));
    db.listMeetings.mockResolvedValue([
      // Newest first, as listMeetings returns them.
      prior("m_later", "2026-08-04T09:00:00.000Z", { templateId: "interview" }),
      prior("m_colleague", "2026-07-27T09:00:00.000Z", { templateId: "sales-discovery", createdBy: "usr_other" }),
      prior("m_other_series", "2026-07-26T09:00:00.000Z", { templateId: "retrospective", title: "Board review" }),
      prior("m_unset", "2026-07-25T09:00:00.000Z"),
      prior("m_week_before", "2026-07-21T09:00:00.000Z", { templateId: "standup" }),
      prior("m_older", "2026-07-14T09:00:00.000Z", { templateId: "one-to-one" }),
    ]);

    await enqueueEnhance("m_000000000001");

    await vi.waitFor(() => expect(store.current().enhancedNotes).toBe("## Enhanced"));
    expect(db.listMeetings).toHaveBeenCalledWith("org_1", OWNER);
    expect(ai.enhanceMeeting.mock.calls[0][6]).toBe(noteTemplate("standup"));
    expect(store.current().templateId).toBe("standup");
  });

  it("is per owner: a colleague's template in the same series does not carry over", async () => {
    const store = storeHolding(mtg({ createdBy: OWNER }));
    db.listMeetings.mockResolvedValue([
      prior("m_colleague", "2026-07-21T09:00:00.000Z", { templateId: "sales-discovery", createdBy: "usr_other" }),
    ]);

    await enqueueEnhance("m_000000000001");

    await vi.waitFor(() => expect(store.current().enhancedNotes).toBe("## Enhanced"));
    expect(ai.enhanceMeeting.mock.calls[0][6]).toBeNull();
    expect(store.current().templateId).toBeUndefined();
  });

  it("lets the meeting's own pick win, standard included, without a lookup", async () => {
    storeHolding(mtg({ createdBy: OWNER, templateId: "standard" }));
    db.listMeetings.mockResolvedValue([prior("m_week_before", "2026-07-21T09:00:00.000Z", { templateId: "standup" })]);

    await enqueueEnhance("m_000000000001");

    await vi.waitFor(() => expect(ai.enhanceMeeting).toHaveBeenCalledTimes(1));
    expect(db.listMeetings).not.toHaveBeenCalled();
    expect(ai.enhanceMeeting.mock.calls[0][6]?.sections).toEqual([]);
  });

  it("writes the standard notes when the lookup fails", async () => {
    const store = storeHolding(mtg({ createdBy: OWNER }));
    db.listMeetings.mockRejectedValue(new Error("connection terminated"));

    await enqueueEnhance("m_000000000001");

    await vi.waitFor(() => expect(store.current().enhancedNotes).toBe("## Enhanced"));
    expect(ai.enhanceMeeting).toHaveBeenCalledTimes(1);
    expect(ai.enhanceMeeting.mock.calls[0][6]).toBeNull();
  });
});
