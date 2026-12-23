/**
 * The in-container half of scripts/compose-smoke.sh, run inside the app image against the stack's own
 * database.
 * setup <admin email>: makes a board, a document template and an automation that renders it for each new
 * record, then prints a key for the admin as JSON.
 * check <record id>: waits (up to 120 s) for that automation's run and its PDF, which only the worker and the
 * renderer container can make between them.
 */
import { sql } from "drizzle-orm";
import { loadActor, loadSystemPrincipal, systemActor } from "@/lib/access/actor";
import { mintApiKey } from "@/lib/auth/api-keys";
import { applyNow } from "@/lib/changesets/proposals";
import { pgClient } from "@/lib/db/client";
import { one, withCommandTx } from "@/lib/db/tx";
import { createTemplate, publishTemplateVersion } from "@/lib/documents/templates";
import { registerAppWriteHooks } from "@/lib/write-hooks";

async function setup(email: string) {
  registerAppWriteHooks();
  const admin = await withCommandTx(async (tx) => {
    const row = await one<{ id: string }>(tx, sql`SELECT id FROM principal WHERE email = ${email.toLowerCase()} AND kind = 'member' AND role = 'admin'`);
    if (!row) throw new Error(`no admin ${email}`);
    return loadActor(tx, row.id, { recentAuth: true });
  });
  await applyNow(admin, { operations: [
    { op: "create_object_type", key: "task", name: "Task", numberPrefix: "TSK" },
    { op: "create_board", key: "smoke", name: "Smoke", objectType: "task", visibility: "org", editPreset: "edit_all" },
  ] });
  const tpl = await withCommandTx((tx) => createTemplate({ tx, actor: admin }, { key: "smoke_report", name: "Smoke report", objectType: "task" }));
  await withCommandTx((tx) => publishTemplateVersion({ tx, actor: admin }, {
    templateId: tpl.id, body: "<h1>Smoke report {{record.display_id}}</h1><p>{{record.title}}</p>",
  }));
  await applyNow(admin, { operations: [
    { op: "create_automation", key: "render_on_create", name: "New task → report", objectType: "task", boards: ["smoke"], definition: {
      trigger: { kind: "record.created" },
      actions: [{ kind: "render_document", template: tpl.id }],
    } },
  ] });
  const system = await withCommandTx(async (tx) => systemActor(await loadSystemPrincipal(tx, admin.principal.workspaceId)));
  const key = await withCommandTx((tx) => mintApiKey(tx, system, { label: "compose smoke", principalId: admin.principal.id }));
  console.log(JSON.stringify({ key: key.key }));
}

async function check(recordId: string) {
  const deadline = Date.now() + 120_000;
  for (;;) {
    const state = await withCommandTx(async (tx) => ({
      run: await one<{ state: string; error: unknown }>(tx, sql`
        SELECT state, error FROM automation_run WHERE record_id = ${recordId}::uuid ORDER BY started_at DESC LIMIT 1`),
      doc: await one<{ page_count: number; size_bytes: string }>(tx, sql`
        SELECT page_count, size_bytes::text FROM rendered_document WHERE record_id = ${recordId}::uuid LIMIT 1`),
    }));
    if (state.run?.state === "succeeded" && state.doc) {
      console.log(JSON.stringify({ run: "succeeded", pages: state.doc.page_count, bytes: Number(state.doc.size_bytes) }));
      return;
    }
    if (state.run?.state === "failed" || Date.now() > deadline) {
      console.log(JSON.stringify({ run: state.run?.state ?? "none", error: state.run?.error ?? null, document: Boolean(state.doc) }));
      process.exitCode = 1;
      return;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// tsx runs this package's scripts as CommonJS: no top-level await.
const [mode, arg] = process.argv.slice(2);
(mode === "setup" ? setup(arg!) : mode === "check" ? check(arg!) : Promise.reject(new Error("usage: smoke-flow.ts setup <email> | check <record id>")))
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => pgClient().end());
