import { sql } from "@/lib/db/client";

/**
 * MW-2 makes an unstaffed tenant answer with voicemail. Fixtures that exercise
 * the queue path staff the tenant with a present console: an active agent
 * session of a dedicated user whose heartbeat is ahead of the test's clock, so
 * a slow test cannot fall out of the staffed window part-way through.
 */
export async function staffTenant(tenantId: string, suffix = "0"): Promise<{ userId: string; agentSessionId: string }> {
  const userId = `usr_staff${suffix.padEnd(11, "x")}`.slice(0, 20);
  const agentSessionId = `ses_staff${suffix.padEnd(11, "x")}`.slice(0, 20);
  await sql`INSERT INTO users (id, email, name, role) VALUES (${userId}, ${`${userId}@staff.test`}, 'Staffing console', 'member')
    ON CONFLICT (id) DO NOTHING`;
  await sql`INSERT INTO agent_sessions (id, tenant_id, user_id, generation, state, last_heartbeat_at)
    VALUES (${agentSessionId}, ${tenantId}, ${userId}, 1, 'active', clock_timestamp() + interval '1 hour')`;
  return { userId, agentSessionId };
}
