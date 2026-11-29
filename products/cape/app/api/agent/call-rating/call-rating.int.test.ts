import { beforeEach, describe, expect, it, vi } from "vitest";
import { sql, db } from "@/lib/db/client";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { env } from "@/lib/config/env";
import { readCallQuality } from "@/lib/calls/quality-read";

const requireApiUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/require-api-user", () => ({ requireApiUser }));
const { POST } = await import("./route");
const { POST: report } = await import("../audio-report/route");

// Anselm: the agent's rating of how a call sounded, kept with the provider the server ran, read by provider.
const CALL = "int_callratings00001", OTHER = "int_callratings00002", LATER = "int_callratings00003";
const base = env().BASE_URL;
const post = (body: unknown) => POST(new Request(`${base}/api/agent/call-rating`, { method: "POST",
  headers: { origin: base, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }));
let userId: string;

beforeEach(async () => {
  await resetDb();
  delete process.env.CAPE_VOICE_DRIVER;
  await sql`INSERT INTO tenants (id, name) VALUES ('tnt_crt', 'Rating')`;
  await sql`INSERT INTO clients (id, tenant_id, name) VALUES ('cli_crt', 'tnt_crt', 'Rating client')`;
  const staff = await staffTenant("tnt_crt", "crt");
  userId = staff.userId;
  for (const id of [CALL, OTHER, LATER]) await sql`INSERT INTO interactions (id, tenant_id, client_id, direction) VALUES (${id}, 'tnt_crt', 'cli_crt', 'outbound')`;
  for (const [leg, call] of [["leg_callratings0001", CALL], ["leg_callratings0003", LATER]])
    await sql`INSERT INTO legs (id, interaction_id, tenant_id, role, agent_session_id, started_at)
      VALUES (${leg}, ${call}, 'tnt_crt', 'agent', ${staff.agentSessionId}, clock_timestamp())`;
  requireApiUser.mockResolvedValue({ id: userId, email: "agent@staff.test", role: "member", teamLead: false });
});

describe("POST /api/agent/call-rating", () => {
  it("keeps her rating of a call she was on, with the server's provider, and a second rating replaces the first", async () => {
    expect((await post({ interactionId: CALL, score: 2, issues: ["muffled", "delay", "muffled"] })).status).toBe(201);
    expect(await sql`SELECT driver, score, issues FROM call_ratings WHERE interaction_id = ${CALL}`)
      .toEqual([{ driver: "twilio", score: 2, issues: ["muffled", "delay"] }]);
    expect((await post({ interactionId: CALL, score: 4 })).status).toBe(201);
    expect(await sql`SELECT score, issues FROM call_ratings WHERE interaction_id = ${CALL}`).toEqual([{ score: 4, issues: [] }]);
  });

  it("refuses a call she was not on, another origin, a score outside 1 to 5 and an issue it does not know", async () => {
    expect((await post({ interactionId: OTHER, score: 3 })).status).toBe(404);
    const crossOrigin = await POST(new Request(`${base}/api/agent/call-rating`, { method: "POST",
      headers: { origin: "https://elsewhere.invalid" }, body: JSON.stringify({ interactionId: CALL, score: 3 }) }));
    expect(crossOrigin.status).toBe(403);
    for (const bad of [{ interactionId: CALL, score: 0 }, { interactionId: CALL, score: 6 }, { interactionId: CALL, score: 3, issues: ["loud"] }, "nope"])
      expect((await post(bad)).status).toBe(400);
    expect(await sql`SELECT 1 FROM call_ratings`).toHaveLength(0);
  });

  it("reads ratings and the browser's measures side by side, by provider, as an A/B test moves the server", async () => {
    const audio = (interactionId: string, jitterMs: number) => report(new Request(`${base}/api/agent/audio-report`, { method: "POST",
      headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ interactionId, report: { samples: 4, received: { jitterMs, concealedPct: 1.5 }, network: { rttMs: 300 } } }) }));
    await post({ interactionId: CALL, score: 2, issues: ["muffled"] });
    expect((await audio(CALL, 20)).status).toBe(201);
    process.env.CAPE_VOICE_DRIVER = "telnyx";
    await post({ interactionId: LATER, score: 5 });
    expect((await audio(LATER, 8)).status).toBe(201);
    expect(await sql`SELECT driver FROM call_audio_reports ORDER BY driver`).toEqual([{ driver: "telnyx" }, { driver: "twilio" }]);
    const { providers } = await readCallQuality(db, "tnt_crt", 14);
    expect(providers.map(p => [p.driver, p.rated, p.averageScore, p.scores, p.issues.muffled, p.measured.calls, p.measured.jitterMs, p.measured.roundTripMs])).toEqual([
      ["telnyx", 1, 5, [0, 0, 0, 0, 1], 0, 1, 8, 300],
      ["twilio", 1, 2, [0, 1, 0, 0, 0], 1, 1, 20, 300],
    ]);
  });
});
