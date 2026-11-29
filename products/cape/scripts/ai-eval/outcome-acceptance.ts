/**
 * §2.5 for pre-fill (`00` §5 Q4; plan 05 A2): the ONLY writer of `outcome_prefill_gates`. Until it writes a row for an
 * outcome, wrap-up shows that outcome as a hint beside the tiles and never chooses it for the agent.
 *
 *   DATABASE_URL=… npx tsx scripts/ai-eval/outcome-acceptance.ts --set provisional-m1 --calibrators usr_a,usr_b \
 *     --model claude-sonnet-5 [--calibration-calls calls.txt | int_…,int_…] [--prompt-version summary-v1] \
 *     [--report-dir <dir>] [--write --approved-by usr_admin]
 *
 * It measures the hint of each call's latest transcript — made by exactly this model and prompt — against the blind
 * labels leads gave on "Label outcomes (blind)", leaving out labels by anyone who calibrated the prompt (they must be
 * named: `--calibrators none` says nobody did) and the calls used to calibrate it. Per outcome: recall ≥ 0.85, false
 * flags ≤ 10%, at least 20 true cases (`lib/ai/acceptance.ts`). It writes a report, always; with `--write` and an admin
 * named in `--approved-by`, one gate row per passing outcome, in one transaction that sets `cape.writer` (the table's
 * trigger refuses every other writer). Without `--write` it writes nothing to the database.
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import postgres from "postgres";
import { prefillable, scoreAcceptance, SIDE_EFFECT_REFUSAL, type AcceptanceResult } from "@/lib/ai/acceptance";
import { builtinByLogName, findOutcome } from "@/lib/campaigns/builtin";
import { PROMPT_VERSION } from "@/lib/ai/summary";
import { newId } from "@/lib/ids";
import { OUTCOME_SET_NAMES, outcomesFor, type OutcomeSet } from "@/lib/outbound/outcomes";

export interface AcceptanceOptions {
  /** The model the summaries were made by (`call_analyses.model`): Codefox Admin chooses it, so it is named, never assumed. */
  tenantId?: string; set: string; model: string; promptVersion?: string;
  calibrators: string[]; calibrationCalls: string[]; write: boolean; approvedBy?: string; reportDir: string;
}
export interface AcceptanceRun { reportId: string; reportPath: string; result: AcceptanceResult; written: string[]; refusedWrite: string | null }

const SETS = Object.fromEntries(Object.entries(OUTCOME_SET_NAMES).map(([k, v]) => [v, k as OutcomeSet])) as Record<string, OutcomeSet>;

export async function runAcceptance(sql: postgres.Sql, o: AcceptanceOptions): Promise<AcceptanceRun> {
  const set = SETS[o.set];
  if (!set) throw new Error(`--set must be one of ${Object.keys(SETS).join(", ")}`);
  const model = o.model, promptVersion = o.promptVersion ?? PROMPT_VERSION;
  if (!model) throw new Error("--model is required: the model Codefox Admin made the summaries with (call_analyses.model)");
  const tenants = o.tenantId ? [{ id: o.tenantId }] : await sql<{ id: string }[]>`SELECT id FROM tenants LIMIT 2`;
  if (tenants.length !== 1) throw new Error("--tenant is required (more than one tenant)");
  const tenantId = tenants[0].id;
  const labels = await sql<{ interaction_id: string; outcome: string; labelled_by: string }[]>`
    SELECT l.interaction_id, l.outcome, l.labelled_by FROM outcome_labels l
    WHERE l.tenant_id = ${tenantId} AND l.outcome_set_version = ${o.set}
      -- A label by someone who took the call is never blind (the API refuses it; this is the second lock).
      AND NOT EXISTS (SELECT 1 FROM legs g JOIN agent_sessions s ON s.id = g.agent_session_id WHERE g.interaction_id = l.interaction_id AND s.user_id = l.labelled_by)`;
  const analyses = await sql<{ interaction_id: string; suggested_outcome: string | null }[]>`
    SELECT DISTINCT ON (a.interaction_id) a.interaction_id, a.suggested_outcome FROM call_analyses a JOIN transcripts t ON t.id = a.transcript_id
    WHERE a.tenant_id = ${tenantId} AND a.outcome_set = ${o.set} AND a.model = ${model} AND a.prompt_version = ${promptVersion}
      AND t.revision = (SELECT max(revision) FROM transcripts WHERE segment_id = t.segment_id)
    ORDER BY a.interaction_id, a.created_at DESC`;
  const result = scoreAcceptance({ outcomes: outcomesFor(set), calibrators: o.calibrators, calibrationCalls: o.calibrationCalls,
    labels: labels.map(l => ({ interactionId: l.interaction_id, outcome: l.outcome, labelledBy: l.labelled_by })),
    analyses: analyses.map(a => ({ interactionId: a.interaction_id, suggestedOutcome: a.suggested_outcome })) });
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const reportId = `acc_${stamp}_${randomBytes(3).toString("hex")}`;
  // Review 7c M-6: an outcome that does something when saved never gets a gate row, however well it measured.
  const builtin = builtinByLogName(o.set);
  for (const r of result.outcomes) {
    const def = builtin ? findOutcome(builtin.definition, r.outcome)?.def : null;
    if (r.passed && def && !prefillable(def.flags)) { r.passed = false; r.refusals.push(SIDE_EFFECT_REFUSAL); }
  }
  const passing = result.outcomes.filter(r => r.passed);
  let refusedWrite: string | null = null;
  const written: string[] = [];
  if (o.write) {
    const [approver] = o.approvedBy ? await sql<{ role: string }[]>`SELECT role FROM users WHERE id = ${o.approvedBy}` : [];
    if (!approver || approver.role !== "admin") refusedWrite = "--approved-by must name a manager";
    else if (!passing.length) refusedWrite = "no outcome passed — nothing written";
    else await sql.begin(async tx => {
      await tx`SELECT set_config('cape.writer', 'outcome-acceptance', true)`;
      for (const r of passing) {
        const id = newId("opg");
        await tx`INSERT INTO outcome_prefill_gates (id, tenant_id, outcome_set_version, outcome, model, prompt_version, acceptance_report_id, report, approved_by)
          VALUES (${id}, ${tenantId}, ${o.set}, ${r.outcome}, ${model}, ${promptVersion}, ${reportId}, ${tx.json(JSON.parse(JSON.stringify(r)))}, ${o.approvedBy!})
          ON CONFLICT (tenant_id, outcome_set_version, outcome, model, prompt_version) DO NOTHING`;
        written.push(r.outcome);
      }
    });
  }
  await mkdir(o.reportDir, { recursive: true });
  const reportPath = path.join(o.reportDir, `${reportId}.json`);
  await writeFile(reportPath, JSON.stringify({ reportId, at: new Date().toISOString(), tenantId, set: o.set, model, promptVersion,
    calibrators: o.calibrators, calibrationCalls: o.calibrationCalls.length, rule: "recall >= 0.85, false flags <= 0.10, >= 20 true cases, per outcome",
    ...result, written, refusedWrite }, null, 2));
  return { reportId, reportPath, result, written, refusedWrite };
}

async function main() {
  const { values } = parseArgs({ options: { set: { type: "string" }, tenant: { type: "string" }, model: { type: "string" }, "prompt-version": { type: "string" },
    calibrators: { type: "string" }, "calibration-calls": { type: "string" }, write: { type: "boolean", default: false }, "approved-by": { type: "string" },
    "report-dir": { type: "string", default: "ai-eval-reports" } } });
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  if (!values.set) throw new Error("--set is required");
  if (!values.model) throw new Error("--model is required: the model Codefox Admin made the summaries with (call_analyses.model)");
  if (values.calibrators === undefined) throw new Error("--calibrators is required: the users who calibrated the prompt, comma-separated, or `none`");
  const calibrators = values.calibrators === "none" ? [] : values.calibrators.split(",").map(s => s.trim()).filter(Boolean);
  const callsArg = values["calibration-calls"] ?? "";
  const calibrationCalls = /^int_/.test(callsArg) || !callsArg ? callsArg.split(",").map(s => s.trim()).filter(Boolean)
    : (await readFile(callsArg, "utf8")).split(/\s+/).filter(Boolean);
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const run = await runAcceptance(sql, { set: values.set, tenantId: values.tenant, model: values.model, promptVersion: values["prompt-version"],
      calibrators, calibrationCalls, write: !!values.write, approvedBy: values["approved-by"], reportDir: values["report-dir"]! });
    for (const r of run.result.outcomes)
      console.log(`${r.passed ? "PASS" : "FAIL"} ${r.outcome}: ${r.trueCases} true cases, recall ${r.recall?.toFixed(3) ?? "n/a"}, false flags ${r.falseFlags?.toFixed(3) ?? "n/a"}${r.refusals.length ? ` — ${r.refusals.join("; ")}` : ""}`);
    console.log(`Measured ${run.result.measured} call(s); dropped ${JSON.stringify(run.result.dropped)}. Report: ${run.reportPath}`);
    if (values.write) console.log(run.refusedWrite ? `Nothing written: ${run.refusedWrite}` : `Gate rows written for: ${run.written.join(", ")}`);
    else console.log("Dry run: nothing written to the database (add --write --approved-by <admin>).");
    if (values.write && run.refusedWrite) process.exitCode = 2;
  } finally {
    await sql.end();
  }
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
