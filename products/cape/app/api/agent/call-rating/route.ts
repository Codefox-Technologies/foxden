import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import { consoleUser, readJson } from "@/lib/agent/api";
import { RATING_ISSUES } from "@/lib/calls/rating";
import { db } from "@/lib/db/client";
import { driverConfig } from "@/lib/driver/config";
import { newId } from "@/lib/ids";

export const dynamic = "force-dynamic";

const body = z.object({
  interactionId: z.string().regex(/^int_[A-Za-z0-9]{16}$/),
  score: z.number().int().min(1).max(5),
  issues: z.array(z.enum(RATING_ISSUES)).max(RATING_ISSUES.length).optional(),
}).strict();
const noStore = { "cache-control": "no-store" };

/**
 * Anselm: at wrap-up the agent rates how the call sounded (1 to 5) and ticks what was wrong. Only for a call
 * she was on (as `audio-report`); a second rating of the same call replaces her first. Kept with the provider this
 * server runs (`CAPE_VOICE_DRIVER`), so an A/B test that moves the server between providers can be read by provider.
 *   POST { interactionId, score, issues? } → 201 { id } | 404 not her call
 */
export async function POST(req: Request) {
  const user = await consoleUser(req, true);
  if (user instanceof Response) return user;
  const input = await readJson(req, body);
  if (input instanceof Response) return input;
  const issues = [...new Set(input.issues ?? [])];
  const [stored] = await db.execute<{ id: string }>(sql`
    INSERT INTO call_ratings (id, tenant_id, interaction_id, user_id, driver, score, issues)
    SELECT ${newId("crt")}, i.tenant_id, i.id, ${user.id}, ${driverConfig().id}, ${input.score}, ${sql`ARRAY[${sql.join(issues.map(x => sql`${x}`), sql`, `)}]::text[]`}
    FROM interactions i
    WHERE i.id = ${input.interactionId} AND EXISTS (SELECT 1 FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id
      WHERE l.interaction_id = i.id AND l.role = 'agent' AND s.user_id = ${user.id})
    ON CONFLICT (interaction_id, user_id) DO UPDATE SET score = EXCLUDED.score, issues = EXCLUDED.issues, driver = EXCLUDED.driver,
      updated_at = clock_timestamp()
    RETURNING id`);
  if (!stored) return Response.json({ code: "not_found" }, { status: 404, headers: noStore });
  return Response.json({ id: stored.id }, { status: 201, headers: noStore });
}
