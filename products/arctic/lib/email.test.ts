import { beforeEach, describe, expect, it } from "vitest";

// email.ts is `import "server-only"` (it reads RESEND_API_KEY at send-time and
// posts to Resend). Stub the guard so vitest can load the module — the actual
// send never runs in unit tests, only the pure renderer + validators.
import { vi } from "vitest";
vi.mock("server-only", () => ({}));

import {
  __resetRateLimitForTest,
  checkRateLimit,
  escapeHtml,
  renderMeetingShareEmail,
  validateEmail,
  type ShareEmailPayload,
} from "./email";
import type { Meeting } from "./types";

function baseMeeting(overrides: Partial<Meeting> = {}): Meeting {
  return {
    id: "m_abc123def456",
    title: "Weekly sync",
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/bef-dcrx-uik",
    botId: null,
    startedAt: "2026-07-01T14:00:00.000Z",
    durationSec: 42 * 60,
    status: "done",
    participants: ["Alice", "Bob"],
    rawNotes: "",
    enhancedNotes: null,
    summary: {
      tldr: "We picked Q3 priorities.",
      decisions: ["Ship auth by August."],
      actionItems: [{ id: "a1", text: "Wire OAuth callback", owner: "Alice", done: false }],
      topics: ["Q3 planning", "Auth"],
    },
    transcript: [
      { id: "s1", t: 0, speaker: "Alice", text: "Hello team." },
      { id: "s2", t: 12, speaker: "Bob", text: "Hi Alice." },
    ],
    ...overrides,
  };
}

function basePayload(overrides: Partial<ShareEmailPayload> = {}): ShareEmailPayload {
  return {
    meeting: baseMeeting(),
    recipients: ["dev@example.com"],
    fromName: "Zoltan",
    fromEmail: "zoltan@codefox.ai",
    include: { summary: true, transcript: true, recording: false },
    message: "",
    shareUrl: "https://recall.example.com/m/weekly-sync-abc123def456",
    ...overrides,
  };
}

describe("validateEmail", () => {
  it("accepts common shapes", () => {
    expect(validateEmail("a@b.co")).toBe(true);
    expect(validateEmail("first.last+tag@sub.example.com")).toBe(true);
  });

  it("rejects garbage", () => {
    expect(validateEmail("")).toBe(false);
    expect(validateEmail("not-an-email")).toBe(false);
    expect(validateEmail("a@b")).toBe(false); // no dot in domain
    expect(validateEmail("a@@b.com")).toBe(false);
    expect(validateEmail("@example.com")).toBe(false);
    expect(validateEmail("zoltan@exa mple.com")).toBe(false); // internal space
    // control char (embedded newline)
    expect(validateEmail("zoltan@ex\nample.com")).toBe(false);
  });

  it("rejects excessively long addresses", () => {
    const long = "a".repeat(250) + "@x.co";
    expect(validateEmail(long)).toBe(false);
  });
});

describe("checkRateLimit", () => {
  beforeEach(() => __resetRateLimitForTest());

  it("allows 5 sends per user per hour", () => {
    const t0 = 1_000_000_000;
    for (let i = 0; i < 5; i++) {
      const r = checkRateLimit("u1", t0 + i * 1000);
      expect(r.ok).toBe(true);
    }
    const sixth = checkRateLimit("u1", t0 + 6000);
    expect(sixth.ok).toBe(false);
    expect(sixth.retryAfter).toBeGreaterThan(0);
    expect(sixth.remaining).toBe(0);
  });

  it("resets after the window elapses", () => {
    const t0 = 2_000_000_000;
    for (let i = 0; i < 5; i++) checkRateLimit("u2", t0 + i);
    expect(checkRateLimit("u2", t0 + 10).ok).toBe(false);
    // 1h + 1s later
    const later = t0 + 60 * 60 * 1000 + 1000;
    expect(checkRateLimit("u2", later).ok).toBe(true);
  });

  it("scopes per user", () => {
    const t0 = 3_000_000_000;
    for (let i = 0; i < 5; i++) checkRateLimit("u3", t0 + i);
    expect(checkRateLimit("u3", t0 + 10).ok).toBe(false);
    // Different user is still under quota.
    expect(checkRateLimit("u4", t0 + 10).ok).toBe(true);
  });
});

describe("escapeHtml", () => {
  it("escapes the five characters that matter", () => {
    expect(escapeHtml('<script>alert("x")</script>')).toBe(
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;",
    );
    expect(escapeHtml("it's & works")).toBe("it&#39;s &amp; works");
  });

  it("is safe in attribute contexts", () => {
    // A double-quote-terminated attribute never breaks out.
    const evil = '" onerror="alert(1)';
    const escaped = escapeHtml(evil);
    expect(escaped).not.toContain('"');
    expect(escaped).toContain("&quot;");
  });
});

describe("renderMeetingShareEmail", () => {
  it("produces html, text, and a subject", () => {
    const r = renderMeetingShareEmail(basePayload());
    expect(r.html).toContain("<html");
    expect(r.html).toContain("Weekly sync");
    expect(r.text).toContain("Weekly sync");
    expect(r.subject).toBe("[Arctic] Weekly sync");
  });

  it("falls back to 'Meeting recap' when title is blank", () => {
    const r = renderMeetingShareEmail(
      basePayload({ meeting: baseMeeting({ title: "" }) }),
    );
    expect(r.subject).toBe("[Arctic] Meeting recap");
    expect(r.html).toContain("Meeting recap");
  });

  it("HTML-escapes the meeting title (XSS)", () => {
    const r = renderMeetingShareEmail(
      basePayload({ meeting: baseMeeting({ title: '<script>bad()</script>' }) }),
    );
    expect(r.html).not.toContain("<script>bad()");
    expect(r.html).toContain("&lt;script&gt;bad()&lt;/script&gt;");
  });

  it("converts \\n in a user message into <br> (after escaping)", () => {
    const r = renderMeetingShareEmail(
      basePayload({ message: "hi\n<b>there</b>\nfriend" }),
    );
    // The <b> is escaped ...
    expect(r.html).toContain("&lt;b&gt;there&lt;/b&gt;");
    // ... and newlines are <br>-linked.
    expect(r.html).toContain("hi<br>");
  });

  it("caps the transcript at 80 turns and notes overflow", () => {
    // Alternating speakers so every segment is its own turn.
    const big = Array.from({ length: 100 }, (_, i) => ({
      id: `s${i}`,
      t: i * 1000, // far apart so the turn grouper never merges across gaps
      speaker: i % 2 === 0 ? "Alice" : "Bob",
      text: `line ${i}`,
    }));
    const r = renderMeetingShareEmail(
      basePayload({ meeting: baseMeeting({ transcript: big }) }),
    );
    expect(r.html).toContain("line 79");
    expect(r.html).not.toContain("line 80");
    expect(r.html).toContain("And 20 more turn");
    expect(r.text).toContain("And 20 more turn");
  });

  it("applies speakerNames when rendering the transcript", () => {
    const r = renderMeetingShareEmail(
      basePayload({
        meeting: baseMeeting({
          speakerNames: { Alice: "Alice Jones" },
        }),
      }),
    );
    expect(r.html).toContain("Alice Jones");
  });

  it("omits sections that aren't included", () => {
    const r = renderMeetingShareEmail(
      basePayload({ include: { summary: false, transcript: false, recording: false } }),
    );
    expect(r.html).not.toContain("Summary");
    expect(r.html).not.toContain("Transcript</h2>");
  });

  it("shows a recording link only when include.recording AND meeting has a recording", () => {
    const withRec = renderMeetingShareEmail(
      basePayload({
        meeting: baseMeeting({
          recordings: [
            { id: "seg1", startedAt: "2026-07-18T10:00:00.000Z", durationSec: 600, sizeBytes: 1024 },
          ],
        }),
        include: { summary: false, transcript: false, recording: true },
      }),
    );
    expect(withRec.html).toContain("Watch the recording in Arctic");

    const noRec = renderMeetingShareEmail(
      basePayload({
        include: { summary: false, transcript: false, recording: true },
      }),
    );
    expect(noRec.html).not.toContain("Watch the recording in Arctic");
  });
});

describe("renderMeetingShareEmail — redesigned output", () => {
  it("includes enhanced notes rendered from markdown (headings, tables, checkboxes)", () => {
    const { html, text } = renderMeetingShareEmail(
      basePayload({
        meeting: baseMeeting({
          enhancedNotes:
            "## Rollout plan\n- agreed on stages\n- [ ] follow up with legal\n\n| Layer | Owner |\n|---|---|\n| API | Alice |",
        }),
      }),
    );
    expect(html).toContain("Rollout plan");
    expect(html).toContain("agreed on stages");
    expect(html).toContain("☐");
    expect(html).toMatch(/<table[^>]*>[\s\S]*Layer[\s\S]*Alice/);
    expect(text).toContain("Rollout plan");
  });

  it("omits the notes when include.notes is false", () => {
    const { html } = renderMeetingShareEmail(
      basePayload({
        meeting: baseMeeting({ enhancedNotes: "## Rollout plan\n- agreed" }),
        include: { summary: true, transcript: false, recording: false, notes: false },
      }),
    );
    expect(html).not.toContain("Rollout plan");
  });

  it("formats the meta line humanely — no raw seconds, tidy duration", () => {
    const { html } = renderMeetingShareEmail(
      basePayload({ meeting: baseMeeting({ durationSec: 3600 }) }),
    );
    expect(html).not.toContain("14:00:00");
    expect(html).toContain("14:00 UTC");
    expect(html).not.toContain("1h 0m");
  });

  it("leaves the length out of the meta line when the meeting has none", () => {
    const { html, text } = renderMeetingShareEmail(
      basePayload({ meeting: baseMeeting({ durationSec: 0 }) }),
    );
    expect(html).not.toContain("0m");
    expect(text).not.toContain("0m");
    expect(html).toContain("14:00 UTC · ");
  });

  it("gives the time the call really ran over the calendar slot", () => {
    const { text } = renderMeetingShareEmail(
      basePayload({ meeting: baseMeeting({ durationSec: 1200, callSec: 660 }) }),
    );
    expect(text).toContain("11m");
    expect(text).not.toContain("20m");
  });

  it("groups consecutive same-speaker segments into one transcript row", () => {
    const { html } = renderMeetingShareEmail(
      basePayload({
        meeting: baseMeeting({
          transcript: [
            { id: "s1", t: 0, speaker: "Alice", text: "First thought." },
            { id: "s2", t: 12, speaker: "Alice", text: "Second thought." },
            { id: "s3", t: 24, speaker: "Bob", text: "A reply." },
          ],
        }),
      }),
    );
    expect(html).toContain("First thought. Second thought.");
  });

  it("prettifies email-shaped speaker labels via the invite list", () => {
    const { html } = renderMeetingShareEmail(
      basePayload({
        meeting: baseMeeting({
          speakerNames: { Alice: "hugo@codefox.ai" },
          invitedAttendees: [
            {
              email: "hugo@codefox.ai",
              displayName: "Hugo Salter",
              responseStatus: "accepted",
              isOrgMember: true,
            },
          ],
        }),
      }),
    );
    expect(html).toContain("Hugo Salter");
    expect(html).not.toContain("hugo@codefox.ai:");
  });

  it("renders topics as one muted line, not pill chips", () => {
    const { html } = renderMeetingShareEmail(basePayload());
    expect(html).not.toContain("border-radius:999px");
    expect(html).toContain("Q3 planning &middot; Auth");
  });

  it("offers an Open in Arctic button up top", () => {
    const { html } = renderMeetingShareEmail(basePayload());
    expect(html).toContain(">Open in Arctic<");
  });
});

describe("renderMeetingShareEmail — Arctic branding", () => {
  it("uses the Arctic accent CTA on the ink wrapper, with a Sora-register title", () => {
    const { html } = renderMeetingShareEmail(basePayload());
    expect(html).toContain("#3E7A99"); // Arctic accent (CTA fill) — @codefox/brand products.json
    expect(html).toContain("#050505"); // machine-ink wrapper — @codefox/brand core.json
    expect(html).toMatch(/Sora[^>]*>Weekly sync/); // display register (Sora + sans fallback), not serif
  });

  it("retired the amber palette and the serif stand-in", () => {
    const { html } = renderMeetingShareEmail(basePayload());
    expect(html).not.toContain("#c08214"); // old brand amber
    expect(html).not.toContain("#8a5a14"); // old amber link ink
    expect(html).not.toContain("Georgia"); // Instrument Serif stand-in, retired with the amber brand
  });

  it("carries the byline device — Codefox in the locked parent orange", () => {
    const { html } = renderMeetingShareEmail(basePayload());
    expect(html).toContain("#E9843A"); // machine accent — byline's ONE drop of parent colour
    expect(html).toContain(">Codefox</b>");
  });

  it("shows the arctic mark from the app's own origin", () => {
    const { html } = renderMeetingShareEmail(basePayload());
    expect(html).toContain("https://recall.example.com/brand/arctic-mark.png");
  });
});

describe("renderMeetingShareEmail: what a spam filter reads", () => {
  // The suite's lint (`@codefox/shared/email/lint`): a text part, a plain subject, no link that shows one
  // address and opens another, nothing hidden but the preview line, no em dash in our own words.
  it("the recap and the share both pass the deliverability lint", async () => {
    const { lintReport } = await import("@codefox/shared/email/lint.ts");
    const notes = "## Rollout plan\n- agreed on stages\n- [ ] follow up with legal\n\n| Layer | Owner |\n|---|---|\n| API | Alice |";
    const recap = renderMeetingShareEmail(
      basePayload({
        kind: "recap",
        reason: "opted_in",
        settingsUrl: "https://recall.example.com/settings#recap",
        meeting: baseMeeting({ enhancedNotes: notes }),
        include: { summary: true, transcript: true, recording: false, notes: true },
      }),
    );
    expect(lintReport({ ...recap, optOut: true, headers: { "List-Unsubscribe": "<https://recall.example.com/settings#recap>" } })).toEqual([]);
    const share = renderMeetingShareEmail(basePayload({ include: { summary: false, transcript: false, recording: false, notes: false }, message: "Here is the meeting." }));
    expect(lintReport(share)).toEqual([]);
  });
});
