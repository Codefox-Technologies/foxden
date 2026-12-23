import { expect } from "vitest";
import { sql } from "drizzle-orm";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { journeys, journeyVersions, users } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { passingDocument } from "@/lib/test/campaigns";
import { mcpRequest, suiteIssuer } from "@/lib/test/suite-token";
import { readDefinition, type JourneyDefinition } from "./definition";

export const ISSUER = "https://admin.growth.test";

export interface People {
  manager: User;
  member: User;
  agent: User;
}

export async function seedPeople(): Promise<People> {
  const [manager, member, agent] = await getDb()
    .insert(users)
    .values([
      { id: "usr_manager", email: "tamsin@growth.test", name: "Tamsin Reed", role: "admin" },
      { id: "usr_member", email: "mia@growth.test", name: "Mia", role: "member" },
      { id: "usr_agent", email: "fox@agents.growth.test", name: "Fox", role: "member", kind: "agent" },
    ])
    .returning();
  return { manager: manager!, member: member!, agent: agent! };
}

export async function gatewayFor(POST: (req: Request) => Promise<Response>) {
  const gateway = await suiteIssuer(ISSUER);
  return {
    gateway,
    async call(userId: string, name: string, args: Record<string, unknown> = {}) {
      const res = await POST(mcpRequest({ method: "tools/call", params: { name, arguments: args } }, await gateway.sign(userId)));
      const body = JSON.parse(await res.text()) as { result?: { content: Array<{ text: string }>; isError?: boolean; structuredContent?: Record<string, any> }; error?: { message: string } };
      // A tool the endpoint does not have is a 400 with { error }; every tool's own answer is a 200.
      expect(res.status).toBe(body.error ? 400 : 200);
      if (body.error) return { error: true, text: body.error.message, data: null as any };
      return { error: body.result!.isError === true, text: body.result!.content[0]?.text ?? "", data: body.result!.structuredContent as any };
    },
  };
}

export function stubJwks(gateway: { jwksUrl: string; jwks: unknown }): (input: RequestInfo | URL) => Promise<Response> {
  return async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === gateway.jwksUrl) return Response.json(gateway.jwks);
    return new Response("not here", { status: 404 });
  };
}

export const readyEmail = (label: string, subject = `About ${label}`) => ({ kind: "email", label, subject, document: passingDocument(label) });
export const waitDays = (n: number, label = `Wait ${n} days`) => ({ kind: "wait", label, for: { amount: n, unit: "days" } });

export function definition(steps: unknown[], extra: Partial<Record<keyof JourneyDefinition, unknown>> = {}): JourneyDefinition {
  const read = readDefinition({
    topic_id: "top_newsletter",
    sender_id: "snd_testsender0001",
    time_zone: "Europe/London",
    trigger: { kind: "topic_joined", topic_id: "top_newsletter" },
    steps,
    ...extra,
  });
  if ("error" in read) throw new Error(read.error);
  return read.definition;
}

export async function count(query: ReturnType<typeof sql>): Promise<number> {
  const [row] = (await getDb().execute(query)) as unknown as Array<{ n: number }>;
  return Number(row?.n ?? 0);
}

/** Put live directly, as a release leaves one: for the tests of what runs under a live journey. */
export async function liveJourney(by: User, def: JourneyDefinition, name = "Welcome to Larkmoor", now = new Date()): Promise<{ journeyId: string; versionId: string; definition: JourneyDefinition }> {
  const { createJourney, updateJourney } = await import("./drafts");
  const made = await createJourney(getDb(), by, { name, timeZone: def.time_zone });
  if ("error" in made) throw new Error(made.error);
  const saved = await updateJourney(getDb(), by, made.id, { definition: def });
  if ("error" in saved) throw new Error(saved.error);
  await getDb().update(journeyVersions).set({ state: "live", publishedAt: now, publishedBy: by.id }).where(eq(journeyVersions.id, saved.version.id));
  await getDb()
    .update(journeys)
    .set({ state: "live", liveVersionId: saved.version.id, draftVersionId: null, topicId: def.topic_id, startedAt: now, startedBy: by.id, watchFrom: now, scanFrom: now, nextScanAt: now })
    .where(eq(journeys.id, made.id));
  return { journeyId: made.id, versionId: saved.version.id, definition: saved.version.definition };
}

export const FREE_PACE = { setRate() {}, take: async () => {}, hold() {} };

export async function drive(opts: { from: Date; to: Date; at?: Date[]; before?: (t: Date) => Promise<void>; scan?: boolean; check?: boolean }): Promise<number> {
  const { runScan } = await import("./engine/scan");
  const { advanceDue } = await import("./engine/advance");
  const { runCheck } = await import("./engine/check");
  const { runSendBatch, defaultSendDeps } = await import("@/lib/campaigns/send");
  const db = getDb();
  const forced = [...(opts.at ?? [])].map((d) => d.getTime()).sort((a, b) => a - b);
  let t = opts.from;
  let steps = 0;
  while (t.getTime() <= opts.to.getTime() && steps < 5_000) {
    steps++;
    await opts.before?.(t);
    const live = (await db.execute(sql`SELECT id, state FROM journeys WHERE state IN ('live', 'paused')`)) as unknown as Array<{ id: string; state: string }>;
    if (opts.scan !== false) for (const j of live) if (j.state === "live") await runScan(db, j.id, t);
    for (let i = 0; i < 20; i++) if (!(await advanceDue(db, t)).more) break;
    const carriers = (await db.execute(sql`
      SELECT DISTINCT c.id, c.send_chain FROM campaigns c JOIN campaign_recipients r ON r.campaign_id = c.id
      WHERE c.journey_id IS NOT NULL AND c.state = 'sending' AND r.state IN ('queued', 'sending')`)) as unknown as Array<{ id: string; send_chain: number }>;
    for (const c of carriers) await runSendBatch(db, { campaignId: c.id, chain: c.send_chain }, `job_drive_${steps}_${c.id}`, { ...defaultSendDeps(), pace: FREE_PACE, now: () => t });
    if (opts.check !== false) for (const j of live) await runCheck(db, j.id, t);
    const [next] = (await db.execute(sql`
      SELECT min(e.next_run_at) AS at FROM journey_enrolments e JOIN journeys j ON j.id = e.journey_id AND j.state = 'live'
      WHERE e.state = 'active' AND e.next_run_at > ${t.toISOString()}`)) as unknown as Array<{ at: string | null }>;
    const due = next?.at ? new Date(next.at).getTime() : Infinity;
    const forcedNext = forced.find((f) => f > t.getTime()) ?? Infinity;
    const n = Math.min(due, forcedNext);
    if (n === Infinity) break;
    t = new Date(n);
  }
  return steps;
}

/** A job whose run throws is marked dead, as five failed tries leave one, so a test can kill a scan mid-way. */
export async function runQueuedScans(now: Date, opts: { fault?: (page: number) => void } = {}): Promise<number> {
  const { runScan } = await import("./engine/scan");
  const db = getDb();
  let ran = 0;
  for (let i = 0; i < 500; i++) {
    const [job] = (await db.execute(sql`
      SELECT id, payload FROM job_outbox WHERE kind = 'journey.scan' AND status = 'pending' ORDER BY created_at, id LIMIT 1`)) as unknown as Array<{ id: string; payload: Record<string, unknown> }>;
    if (!job) return ran;
    ran++;
    try {
      opts.fault?.(ran);
      await runScan(db, String(job.payload.journeyId), now, job.payload as never);
      await db.execute(sql`UPDATE job_outbox SET status = 'done', done_at = ${now.toISOString()} WHERE id = ${job.id}`);
    } catch (err) {
      await db.execute(sql`UPDATE job_outbox SET status = 'dead', last_error = ${String(err)} WHERE id = ${job.id}`);
    }
  }
  return ran;
}
