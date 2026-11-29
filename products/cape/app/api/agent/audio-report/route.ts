import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import { consoleUser } from "@/lib/agent/api";
import { db } from "@/lib/db/client";
import { driverConfig } from "@/lib/driver/config";
import { newId } from "@/lib/ids";

export const dynamic = "force-dynamic";

/** A real report is about 1.5 KB; the rest is room for long device names, not for anything else. */
const MAX_BYTES = 16 * 1024;
const group = z.record(z.union([z.string().max(500), z.number(), z.boolean()]));
/** `AudioReport` (`app/console/softphone/quality.ts`): one level of named groups of plain values. */
const report = z.object({
  samples: z.number().int().nonnegative(),
  devices: z.object({ mic: group, output: group, audioContext: group }).partial().strict().optional(),
  received: group.optional(), playout: group.optional(), sent: group.optional(), network: group.optional(),
  browser: z.object({ userAgent: z.string().max(500), connection: group }).partial().strict().optional(),
}).strict();
/** A call she was on, or the console's "Test my headset" echo, which has no call. */
const body = z.union([
  z.object({ interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/), report }).strict(),
  z.object({ test: z.literal("echo"), report }).strict(),
]);
const noStore = { "cache-control": "no-store" };

/**
 * CC-44: at a call's end her console files what her browser measured of its sound — the devices, the
 * received level, jitter buffer and playout delay, the network path — so a line she barely hears can be diagnosed on
 * her side, which Twilio cannot see. Only for a call she was on; best-effort on the console's side, never retried.
 *   POST { interactionId, report } → 201 { id } | 404 not her call | 413 over 16 KB
 *   POST { test: "echo", report } → 201 { id } | 404 no console session ("Test my headset", 0098)
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BYTES) return Response.json({ code: "too_large" }, { status: 413, headers: noStore });
  const raw = await req.text();
  if (Buffer.byteLength(raw) > MAX_BYTES) return Response.json({ code: "too_large" }, { status: 413, headers: noStore });
  let input: z.infer<typeof body>;
  try { input = body.parse(JSON.parse(raw)); } catch { return Response.json({ code: "invalid_request" }, { status: 400, headers: noStore }); }
  if ("test" in input) {
    // Her tenant is her console session's: the test runs only on a console that is signed in to take calls.
    const [stored] = await db.execute<{ id: string }>(sql`
      INSERT INTO call_audio_reports (id, tenant_id, interaction_id, user_id, report, kind, driver)
      SELECT ${newId("aur")}, s.tenant_id, NULL, ${user.id}, ${JSON.stringify(input.report)}::jsonb, 'echo', ${driverConfig().id} FROM agent_sessions s
      WHERE s.user_id = ${user.id} ORDER BY s.started_at DESC LIMIT 1
      RETURNING id`);
    if (!stored) return Response.json({ code: "not_found" }, { status: 404, headers: noStore });
    return Response.json({ id: stored.id }, { status: 201, headers: noStore });
  }
  const [stored] = await db.execute<{ id: string }>(sql`
    INSERT INTO call_audio_reports (id, tenant_id, interaction_id, user_id, report, driver)
    SELECT ${newId("aur")}, i.tenant_id, i.id, ${user.id}, ${JSON.stringify(input.report)}::jsonb, ${driverConfig().id} FROM interactions i
    WHERE i.id = ${input.interactionId} AND EXISTS (SELECT 1 FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id
      WHERE l.interaction_id = i.id AND l.role = 'agent' AND s.user_id = ${user.id})
    RETURNING id`);
  if (!stored) return Response.json({ code: "not_found" }, { status: 404, headers: noStore });
  return Response.json({ id: stored.id }, { status: 201, headers: noStore });
}
