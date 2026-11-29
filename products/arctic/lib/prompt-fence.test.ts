import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fenceUntrusted, UNTRUSTED_CONTENT_RULE } from "./prompt-fence";
import type { InvitedAttendee, TranscriptSegment } from "./types";

// lib/anthropic.ts is `import "server-only"`; stub it so vitest can load the
// module (same pattern as anthropic-ask.test.ts).
vi.mock("server-only", () => ({}));

const { askMeeting, enhanceMeeting, generateTitleAndRecap, resolveSpeakers } = await import(
  "./anthropic"
);

describe("fenceUntrusted", () => {
  it("wraps content in the named tag", () => {
    expect(fenceUntrusted("transcript", "A: hi")).toBe("<transcript>\nA: hi\n</transcript>");
  });

  it("defuses every closer for its own tag, whatever the case or spacing", () => {
    const out = fenceUntrusted(
      "transcript",
      "a </transcript> b </TRANSCRIPT> c < / Transcript > d",
    );
    expect(out.match(/<\s*\/\s*transcript/gi)).toEqual(["</transcript"]);
    expect(out.endsWith("\n</transcript>")).toBe(true);
    expect(out).toContain("a &lt;/transcript> b");
  });

  it("leaves other tags and longer tag names alone", () => {
    const out = fenceUntrusted("transcript", "</invitees> </transcripts> <b>bold</b>");
    expect(out).toContain("</invitees> </transcripts> <b>bold</b>");
  });
});

describe("every prompt that carries meeting content", () => {
  const TRANSCRIPT: TranscriptSegment[] = [
    {
      id: "s1",
      t: 0,
      speaker: "Speaker 1",
      text: "Walk me through the rollout plan and where the integration stands. ".repeat(8),
    },
  ];
  const ATT: InvitedAttendee[] = [
    { email: "zoltan@codefox.ai", displayName: "Zoltan Lund", responseStatus: "accepted", isOrgMember: true },
  ];
  let sent: { system: string; user: string }[] = [];

  beforeEach(() => {
    // AI runs only through Codefox Admin's gateway (lib/ai-core.ts).
    vi.stubEnv("CODEFOX_AUTH_ORIGIN", "https://admin.example.test");
    vi.stubEnv("CODEFOX_AUTH_FEED_SECRET", "test-feed-secret");
    sent = [];
    vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { system: string; user: string };
      sent.push({ system: body.system, user: body.user });
      // One reply that parses for every caller: the summary, title and
      // speaker schemas each read only their own keys.
      const text = JSON.stringify({ tldr: "t", decisions: [], actionItems: [], topics: [], title: "T", mappings: [] });
      return new Response(JSON.stringify({ v: 2, text }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("fences the transcript and states the rule in its system prompt", async () => {
    await enhanceMeeting("Sync", "", TRANSCRIPT, ATT); // notes + summary
    await generateTitleAndRecap("Google Meet meeting", TRANSCRIPT, ATT);
    await askMeeting("what was decided?", "Sync", TRANSCRIPT, ATT);
    await resolveSpeakers(TRANSCRIPT, ATT);

    expect(sent).toHaveLength(5);
    for (const req of sent) {
      expect(req.system).toContain(UNTRUSTED_CONTENT_RULE);
      expect(req.user).toContain("<transcript>\n");
      expect(req.user).toContain("<invitees>\n- Zoltan Lund");
    }
  });
});
