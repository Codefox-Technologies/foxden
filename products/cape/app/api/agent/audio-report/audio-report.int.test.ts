import { beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "@/lib/db/client";
import { resetDb } from "@/lib/test/db";
import { staffTenant } from "@/lib/test/staff";
import { callDetail } from "@/lib/calls/query";
import { env } from "@/lib/config/env";

const requireApiUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/require-api-user", () => ({ requireApiUser }));
const { POST } = await import("./route");

// CC-44: her console files what her browser measured of a call's sound, only for a call she was on.
const CALL = "int_audioreport00001", OTHER = "int_audioreport00002";
const report = { samples: 3, devices: { mic: { label: "Headset Microphone (Logi USB Headset)", echoCancellation: true }, output: { label: "Default - Speakers (Logi USB Headset)" } },
  received: { codec: "audio/opus", jitterBufferMs: 60, levelDbfs: -41.2 }, playout: { delayMs: 30 }, network: { rttMs: 180, candidateType: "srflx" },
  browser: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/157" } };
const base = env().BASE_URL;
const post = (body: unknown) => POST(new Request(`${base}/api/agent/audio-report`, { method: "POST",
  headers: { origin: base, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }));
let userId: string;

beforeEach(async () => {
  await resetDb();
  await sql`INSERT INTO tenants (id, name) VALUES ('tnt_aur', 'Audio')`;
  await sql`INSERT INTO clients (id, tenant_id, name) VALUES ('cli_aur', 'tnt_aur', 'Audio client')`;
  const staff = await staffTenant("tnt_aur", "aur");
  userId = staff.userId;
  for (const id of [CALL, OTHER]) await sql`INSERT INTO interactions (id, tenant_id, client_id, direction) VALUES (${id}, 'tnt_aur', 'cli_aur', 'inbound')`;
  await sql`INSERT INTO legs (id, interaction_id, tenant_id, role, agent_session_id, started_at)
    VALUES ('leg_audioreport0001', ${CALL}, 'tnt_aur', 'agent', ${staff.agentSessionId}, clock_timestamp())`;
  requireApiUser.mockResolvedValue({ id: userId, email: "agent@staff.test", role: "member", teamLead: false });
});

describe("POST /api/agent/audio-report", () => {
  it("stores the report with her call, and get_call's detail carries the latest", async () => {
    const res = await post({ interactionId: CALL, report });
    expect(res.status).toBe(201);
    const [row] = await sql<{ tenant_id: string; user_id: string; report: unknown }[]>`SELECT tenant_id, user_id, report FROM call_audio_reports WHERE interaction_id = ${CALL}`;
    expect(row).toEqual({ tenant_id: "tnt_aur", user_id: userId, report });
    const detail = await callDetail({ id: userId, role: "member", teamLead: false }, CALL);
    expect(detail?.audioReport).toMatchObject({ userId, report });
  });

  it("refuses someone signed out, another origin, a call she was not on, and a body that is not a report", async () => {
    requireApiUser.mockResolvedValueOnce(Response.json({ code: "unauthenticated" }, { status: 401 }));
    expect((await post({ interactionId: CALL, report })).status).toBe(401);
    const crossOrigin = await POST(new Request(`${base}/api/agent/audio-report`, { method: "POST",
      headers: { origin: "https://elsewhere.invalid" }, body: JSON.stringify({ interactionId: CALL, report }) }));
    expect(crossOrigin.status).toBe(403);
    expect((await post({ interactionId: OTHER, report })).status).toBe(404);
    expect((await post({ interactionId: CALL, report: { ...report, extra: 1 } })).status).toBe(400);
    expect((await post("not json")).status).toBe(400);
    expect(await sql`SELECT 1 FROM call_audio_reports`).toHaveLength(0);
  });

  it("stores a \"Test my headset\" echo with no call, under her console session's tenant (18 Nov 2026)", async () => {
    const res = await post({ test: "echo", report });
    expect(res.status).toBe(201);
    const [row] = await sql<{ tenant_id: string; user_id: string; interaction_id: string | null; kind: string; report: unknown }[]>`
      SELECT tenant_id, user_id, interaction_id, kind, report FROM call_audio_reports`;
    expect(row).toEqual({ tenant_id: "tnt_aur", user_id: userId, interaction_id: null, kind: "echo", report });
    expect((await post({ test: "echo", interactionId: CALL, report })).status).toBe(400);
    expect((await post({ test: "other", report })).status).toBe(400);
  });

  it("refuses a report over 16 KB", async () => {
    const res = await post({ interactionId: CALL, report: { ...report, browser: { userAgent: "x".repeat(17 * 1024) } } });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ code: "too_large" });
    expect(await sql`SELECT 1 FROM call_audio_reports`).toHaveLength(0);
  });
});
