import { beforeEach, describe, expect, it } from "vitest";
import { db, sql } from "@/lib/db/client";
import { forms, formVersions, responses, answers, auditEvents } from "@/lib/db/schema";
import { resetDb } from "@/lib/test/db";
import { newId } from "@/lib/ids";

describe("schema mirrors the SQL migrations", () => {
  beforeEach(resetDb);
  it("every drizzle table exists with its columns", async () => {
    const cols = await sql<{ table_name: string; column_name: string }[]>`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`;
    const have = new Set(cols.map((c) => `${c.table_name}.${c.column_name}`));
    for (const [table, cs] of Object.entries({
      forms: ["key", "working_definition", "definition_revision", "responses_revision", "published_version_id", "settings", "allowed_origins", "custom_head_html", "custom_head_hosts", "test_mode", "password_hash", "captcha_tripped_at"],
      form_versions: ["form_id", "number", "definition", "withdrawn_at", "uploads_closed_at"],
      form_assets: ["form_id", "storage_key", "created_at"],
      responses: ["version_id", "resume_token_hash", "rights_token_hash", "hidden", "utm", "meta", "current_page", "suspected_spam", "spam_reasons", "test_mode", "rights_rotation"],
      answers: ["form_id", "version_id", "field_id", "field_key", "value", "text"],
      files: ["storage_key", "sniffed_mime", "scan_status", "retention_at", "purged_at", "processed_at"],
      upload_sessions: ["response_id", "declared_size", "received_bytes", "next_part", "completed_at", "expires_at"],
      signature_handoffs: ["response_id", "field_id", "pair_code", "state", "png", "captured_at", "failed_resolves", "expires_at"],
      deletion_ledger: ["kind", "target_id", "reason", "storage_keys"],
      deliveries: ["destination_id", "event", "response_id", "recipient_id", "status", "payload_hash", "replay_of"],
      destinations: ["type", "config", "frequency", "enabled", "consecutive_failures", "last_digest_at"],
      pairings: ["kind", "base_url", "secret_enc", "paired_by", "paired_at", "last_ok_at"],
      sessions: ["reauth_at"],
      delivery_attempts: ["delivery_id", "status_code", "response_body"],
      exports: ["kind", "storage_key", "status", "retention_at"],
      audit_events: ["actor_type", "action", "target_type", "meta"],
      job_outbox: ["kind", "payload", "idempotency_key", "lease_expires_at"],
      api_keys: ["scope", "revoked_at"],
      recipients: ["form_id", "email", "token_hash", "auth_mode", "single_use", "prefill", "status", "reminder_count", "last_reminded_at", "reminders_stopped", "expires_at"],
      respondent_sessions: ["token_hash", "recipient_id", "response_id", "verified_email", "expires_at", "revoked_at"],
      otp_challenges: ["code_hash", "issued_at", "expires_at", "attempt_count", "locked_until", "consumed_at"],
      response_revisions: ["response_id", "answers", "edited_at"],
      outbound_email_counters: ["day", "count", "ceiling_notified"],
      instance_settings: ["email_daily_ceiling", "captcha_provider", "captcha_site_key", "captcha_secret_enc"],
      theme_presets: ["id", "name", "theme", "created_by", "created_at"],
      instance_fonts: ["id", "family", "weights", "files", "license", "downloaded_by", "downloaded_at"],
      oauth_clients: ["client_id", "client_name", "redirect_uris", "created_at"],
      oauth_auth_codes: ["code_hash", "client_id", "user_id", "redirect_uri", "code_challenge", "scope", "expires_at", "consumed_at"],
      ai_runs: ["form_id", "feature", "filter_hash", "responses_revision", "prompt_version", "response_ids", "model", "tier", "input_tokens", "output_tokens", "latency_ms", "output", "created_at"],
    })) for (const c of cs) expect(have.has(`${table}.${c}`), `${table}.${c}`).toBe(true);
  });
  it("theme_presets and instance_fonts exist with their exact columns", async () => {
    const cols = await sql<{ table_name: string; column_name: string; data_type: string }[]>`
      SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name IN ('theme_presets', 'instance_fonts')
      ORDER BY table_name, ordinal_position`;
    expect(cols.map((c) => `${c.table_name}.${c.column_name}:${c.data_type}`)).toEqual([
      "instance_fonts.id:text",
      "instance_fonts.family:text",
      "instance_fonts.weights:ARRAY",
      "instance_fonts.files:jsonb",
      "instance_fonts.license:text",
      "instance_fonts.downloaded_by:text",
      "instance_fonts.downloaded_at:timestamp with time zone",
      "theme_presets.id:text",
      "theme_presets.name:text",
      "theme_presets.theme:jsonb",
      "theme_presets.created_by:text",
      "theme_presets.created_at:timestamp with time zone",
    ]);
  });
  it("duplicate preset name violates theme_presets_name_uq", async () => {
    const id = newId("tpr");
    await sql`INSERT INTO theme_presets (id, name, theme) VALUES (${id}, 'Team Den', ${JSON.stringify({})}::jsonb)`;
    await expect(
      sql`INSERT INTO theme_presets (id, name, theme) VALUES (${newId("tpr")}, 'Team Den', ${JSON.stringify({})}::jsonb)`,
    ).rejects.toThrow(/theme_presets_name_uq/);
  });
  it("duplicate font family violates instance_fonts_family_uq", async () => {
    await sql`INSERT INTO instance_fonts (id, family, weights, files) VALUES (${newId("fnt")}, 'Sora', ${sql.array([400, 700])}::int[], ${JSON.stringify([])}::jsonb)`;
    await expect(
      sql`INSERT INTO instance_fonts (id, family, weights, files) VALUES (${newId("fnt")}, 'Sora', ${sql.array([400])}::int[], ${JSON.stringify([])}::jsonb)`,
    ).rejects.toThrow(/instance_fonts_family_uq/);
  });
  it("a response pins its version and answers cascade", async () => {
    const formId = newId("frm"), verId = newId("ver"), rspId = newId("rsp");
    const definition = { schemaVersion: 1, pages: [{ id: "p1" }], fields: [], logic: [], variables: [], hiddenFields: [], screens: { thankYou: { message: "x" } }, layout: "classic", theme: {}, settings: {} } as never;
    await db.insert(forms).values({ id: formId, key: "t", name: "T", workingDefinition: definition });
    await db.insert(formVersions).values({ id: verId, formId, number: 1, definition });
    await db.insert(responses).values({ id: rspId, formId, versionId: verId, resumeTokenHash: "h1" });
    await db.insert(answers).values({ id: newId("ans"), responseId: rspId, formId, versionId: verId, fieldId: "f", fieldKey: "f", value: "v", text: "v" });
    await db.insert(auditEvents).values({ id: newId("aud"), actorType: "system", action: "test" });
    await sql`DELETE FROM responses WHERE id = ${rspId}`;
    expect((await sql`SELECT count(*)::int AS n FROM answers`)[0].n).toBe(0);
  });
  it("deleting a recipient nulls responses.recipient_id", async () => {
    const formId = newId("frm"), verId = newId("ver"), rcpId = newId("rcp"), rspId = newId("rsp");
    const definition = { schemaVersion: 1, pages: [{ id: "p1" }], fields: [], logic: [], variables: [], hiddenFields: [], screens: { thankYou: { message: "x" } }, layout: "classic", theme: {}, settings: {} } as never;
    await db.insert(forms).values({ id: formId, key: "t", name: "T", workingDefinition: definition });
    await db.insert(formVersions).values({ id: verId, formId, number: 1, definition });
    await sql`INSERT INTO recipients (id, form_id, email, token_hash) VALUES (${rcpId}, ${formId}, 'r@example.dev', 'th1')`;
    await db.insert(responses).values({ id: rspId, formId, versionId: verId, resumeTokenHash: "h2", recipientId: rcpId });
    await sql`DELETE FROM recipients WHERE id = ${rcpId}`;
    expect((await sql`SELECT recipient_id FROM responses WHERE id = ${rspId}`)[0].recipient_id).toBeNull();
  });
  it("deliveries require exactly one subject", async () => {
    await expect(sql`INSERT INTO deliveries (id, destination_id, event) VALUES ('d', 'x', 'e')`).rejects.toThrow();
  });
  it("one pairing per kind", async () => {
    await sql`INSERT INTO pairings (id, kind, base_url, secret_enc) VALUES (${newId("par")}, 'fennec', 'http://fennec.local', 'v1:x:y:z')`;
    await expect(
      sql`INSERT INTO pairings (id, kind, base_url, secret_enc) VALUES (${newId("par")}, 'fennec', 'http://other.local', 'v1:a:b:c')`,
    ).rejects.toThrow();
  });
  it("recipient-subject deliveries cascade with their recipient", async () => {
    const formId = newId("frm"), dstId = newId("dst"), rcpId = newId("rcp"), dlvId = newId("dlv");
    const definition = { schemaVersion: 1, pages: [{ id: "p1" }], fields: [], logic: [], variables: [], hiddenFields: [], screens: { thankYou: { message: "x" } }, layout: "classic", theme: {}, settings: {} } as never;
    await db.insert(forms).values({ id: formId, key: "t", name: "T", workingDefinition: definition });
    await sql`INSERT INTO destinations (id, form_id, type) VALUES (${dstId}, ${formId}, 'webhook')`;
    await sql`INSERT INTO recipients (id, form_id, email, token_hash) VALUES (${rcpId}, ${formId}, 'r@example.dev', 'th-dlv')`;
    await sql`INSERT INTO deliveries (id, destination_id, event, recipient_id) VALUES (${dlvId}, ${dstId}, 'recipient.opened', ${rcpId})`;
    await sql`DELETE FROM recipients WHERE id = ${rcpId}`;
    expect((await sql`SELECT count(*)::int AS n FROM deliveries WHERE id = ${dlvId}`)[0].n).toBe(0);
  });
});
