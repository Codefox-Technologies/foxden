import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import corpus from "@/evals/assistance-cases.json";
import { aiClient } from "@/lib/ai/client";
import { recordEvaluation } from "@/lib/ai/evaluations";
import { config } from "@/lib/config";
import { createDatabase } from "@/lib/db/client";

export function assertSmokeTarget(env: Record<string, string | undefined> = process.env): void {
  if (env.COMMUNICATIONS_SMOKE_PROOF !== "true") throw new Error("Set COMMUNICATIONS_SMOKE_PROOF=true for the isolated smoke helper.");
  const parsed = new URL(env.DATABASE_URL ?? "");
  if (parsed.protocol !== "postgres:" || parsed.hostname !== "postgres" || parsed.username !== "communications_smoke" || parsed.pathname !== "/communications_smoke") {
    throw new Error("The smoke helper requires the distinct disposable smoke database.");
  }
}

async function main(): Promise<void> {
  assertSmokeTarget();
  const [action, ...args] = process.argv.slice(2);
  const connection = createDatabase(config().DATABASE_URL);
  try {
    if (action === "mark-running") {
      const [runId] = args;
      if (!runId) throw new Error("run ID required");
      const updated = await connection.db.execute(sql`update ai_runs set state = 'running', started_at = clock_timestamp() - interval '91 seconds' where id = ${runId} and state = 'queued' returning id`);
      if (updated.length !== 1) throw new Error("Expected one queued smoke run.");
      await connection.db.execute(sql`insert into ai_usage (run_id, provider, outcome) values (${runId}, 'anthropic', 'running')`);
      console.log("smoke_running_job_ready");
      return;
    }
    if (action === "verify-in-flight") {
      const [runId] = args;
      if (!runId) throw new Error("run ID required");
      const rows = await connection.db.execute(sql`select r.state, r.reason, u.outcome, u.input_tokens, u.output_tokens, u.latency_ms from ai_runs r join ai_usage u on u.run_id = r.id where r.id = ${runId}`);
      const row = rows[0];
      if (rows.length !== 1 || row.state !== "ready" || row.reason !== null || row.outcome !== "ready" || row.input_tokens !== 37 || row.output_tokens !== 19 || Number(row.latency_ms) < 9_000 || Number(row.latency_ms) >= 45_000) throw new Error("In-flight shutdown did not persist the completed run and usage.");
      console.log(`smoke_in_flight_persisted state=${row.state} outcome=${row.outcome} input=${row.input_tokens} output=${row.output_tokens} latency_ms=${row.latency_ms}`);
      return;
    }
    if (action === "verify-original") {
      const [versionId, expectedSha] = args;
      if (!versionId || !expectedSha) throw new Error("version ID and SHA-256 required");
      const rows = await connection.db.execute(sql`select original, sha256, media_type, state from knowledge_versions where id = ${versionId}`);
      const row = rows[0] as { original: Uint8Array; sha256: string; media_type: string; state: string } | undefined;
      if (!row || row.media_type !== "application/pdf" || row.sha256 !== expectedSha || createHash("sha256").update(row.original).digest("hex") !== expectedSha) throw new Error("Original PDF persistence check failed.");
      console.log(`smoke_original_ok state=${row.state}`);
      return;
    }
    if (action === "evaluation") {
      // Auto mode is gated on a passing live evaluation for the configured
      // provider. The smoke plants one for its protocol fixture, shaped as the
      // evaluation CLI would record it, so the gate itself is what the
      // packaged app enforces.
      const provider = aiClient().provider;
      if (provider !== "admin") throw new Error("Configure the fixture provider before recording the smoke evaluation.");
      const record = await recordEvaluation(connection.db, { provider, cases: corpus.cases.length, passed: corpus.cases.length, providerCalls: 0, corpusVersion: corpus.version, reportPath: "planted by scripts/smoke-state.ts for the standalone smoke" });
      console.log(`smoke_evaluation_recorded id=${record.id} provider=${provider} cases=${record.cases}`);
      return;
    }
    if (action === "verify-jobs") {
      const [queuedId, runningId] = args;
      const rows = await connection.db.execute(sql`select r.id, r.state, r.reason, u.outcome from ai_runs r left join ai_usage u on u.run_id = r.id where r.id in (${queuedId}, ${runningId}) order by r.id`);
      const queued = rows.find((row) => row.id === queuedId);
      const running = rows.find((row) => row.id === runningId);
      if (queued?.state !== "ready" || running?.state !== "failed" || running?.reason !== "interrupted" || running?.outcome !== "interrupted") throw new Error("Worker restart job-state check failed.");
      console.log("smoke_jobs_ok queued=ready ambiguous=interrupted");
      return;
    }
    throw new Error("Use mark-running, verify-in-flight, verify-original, evaluation or verify-jobs.");
  } finally {
    await connection.close();
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) await main();
