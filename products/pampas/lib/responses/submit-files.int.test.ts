import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Captcha env is all-or-none and env() is memoised at first use (the db client's
// module load) — hoist the vars above every import so the whole file runs with
// captcha configured. Forms without captcha settings are unaffected (mode absent).
vi.hoisted(() => {
  process.env.CAPTCHA_PROVIDER = "turnstile";
  process.env.CAPTCHA_SITE_KEY = "site-key";
  process.env.CAPTCHA_SECRET = "shh-secret";
});
import { resetDb } from "@/lib/test/db";
import { sql } from "@/lib/db/client";
import { env } from "@/lib/config/env";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { putObject, objectExists } from "@/lib/storage";
import { GET as getForm } from "@/app/api/public/forms/[key]/route";

const DAY = 86_400_000;

const filesDef = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "att", key: "att", type: "file_upload", label: "Attachments", pageId: "p1", validation: {} },
    { id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} },
  ],
  screens: { thankYou: { title: "Thanks" } },
};
const requiredDef = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [{ id: "req", key: "req", type: "file_upload", label: "Required doc", pageId: "p1", required: true, validation: {} }],
  screens: { thankYou: { title: "Thanks" } },
};
// Ruling 17 completion: a signature answer's { fileId } references its uploaded PNG
// exactly like a file_upload array references its files.
const signatureDef = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "sig", key: "sig", type: "signature", label: "Sign here", pageId: "p1" },
    { id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} },
  ],
  screens: { thankYou: { title: "Thanks" } },
};
// No answerable fields at all — the cheapest possible submit for the soft-limit loop.
const bareDef = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [{ id: "s", key: "s", type: "statement", label: "Hi", pageId: "p1" }],
  screens: { thankYou: { title: "Thanks" } },
};

async function publish(def: unknown, key: string, settings?: Record<string, unknown>) {
  const { formId } = await importDefinition(def as never, { key, name: key, dev: true });
  if (settings) await sql`UPDATE forms SET settings = ${JSON.stringify(settings)}::jsonb WHERE id = ${formId}`;
  // Publishing demands a retention choice: a test that stated its own keeps
  // it (ruling 5), everything else publishes with an explicit 365/365.
  await publishForm(
    formId,
    { type: "system" },
    settings?.retention === undefined ? { retention: { responseDays: 365, fileDays: 365 } } : undefined,
  );
  return formId;
}
async function draft(key: string, forceTestMode = false) {
  const d = await createDraft({ formKey: key, hidden: {}, utm: {}, forceTestMode });
  if ("error" in d) throw new Error(d.error);
  await sql`UPDATE responses SET started_at = now() - interval '10 seconds' WHERE id = ${d.responseId}`;
  return d;
}
let seq = 0;
async function insertFile(responseId: string, fieldId: string, withObject = true): Promise<{ id: string; key: string }> {
  const id = `fil_test${String(seq++).padStart(11, "0")}`;
  const key = `files/${responseId}/${id}`;
  await sql`INSERT INTO files (id, response_id, field_id, storage_key, name, size, declared_mime)
            VALUES (${id}, ${responseId}, ${fieldId}, ${key}, 'a.txt', 3, 'text/plain')`;
  if (withObject) await putObject(key, Buffer.from("abc"));
  return { id, key };
}
const submit = (resumeToken: string, answers: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  submitDraft(resumeToken, { answers, ...extra } as never, { nowDate: "2026-08-23" });

describe("submit file integrity + retention + purge", () => {
  beforeEach(resetDb);

  it("filters a dangling file id and a duplicate; the surviving ids persist in answers.value", async () => {
    await publish(filesDef, "att");
    const d = await draft("att");
    const f = await insertFile(d.responseId, "att");
    const r = await submit(d.resumeToken, { att: [f.id, "fil_bogusbogusbogus", f.id] });
    expect(r).toMatchObject({ ok: true, alreadySubmitted: false });
    const [row] = await sql`SELECT value FROM answers WHERE response_id = ${d.responseId} AND field_id = 'att'`;
    expect(row.value).toEqual([f.id]);
  });

  it("filters a file id belonging to another response", async () => {
    await publish(filesDef, "att");
    const mine = await draft("att");
    const other = await draft("att");
    const foreign = await insertFile(other.responseId, "att");
    const r = await submit(mine.resumeToken, { att: [foreign.id] });
    expect(r).toMatchObject({ ok: true });
    const [row] = await sql`SELECT value FROM answers WHERE response_id = ${mine.responseId} AND field_id = 'att'`;
    expect(row.value).toEqual([]);
    // the foreign file survives untouched on its own response
    const [f] = await sql`SELECT id FROM files WHERE id = ${foreign.id}`;
    expect(f).toBeDefined();
  });

  it("a required upload field whose only id was foreign fails required_missing", async () => {
    await publish(requiredDef, "reqform");
    const mine = await draft("reqform");
    const other = await draft("reqform");
    const foreign = await insertFile(other.responseId, "req");
    const r = await submit(mine.resumeToken, { req: [foreign.id] });
    expect(r).toMatchObject({ ok: false, code: "required_missing" });
    const [row] = await sql`SELECT status FROM responses WHERE id = ${mine.responseId}`;
    expect(row.status).toBe("draft");
  });

  it("stamps files.retention_at from fileDays ?? responseDays; null keeps NULL", async () => {
    const cases: Array<{ key: string; retention: Record<string, unknown>; days: number | null }> = [
      { key: "r30", retention: { responseDays: 30 }, days: 30 },
      { key: "r7", retention: { responseDays: 30, fileDays: 7 }, days: 7 },
      { key: "rkeep", retention: { responseDays: null }, days: null },
    ];
    for (const c of cases) {
      await publish(filesDef, c.key, { retention: c.retention });
      const d = await draft(c.key);
      const f = await insertFile(d.responseId, "att");
      expect((await submit(d.resumeToken, { att: [f.id] })).ok).toBe(true);
      const [row] = await sql`SELECT retention_at, (SELECT submitted_at FROM responses WHERE id = ${d.responseId}) AS submitted_at FROM files WHERE id = ${f.id}`;
      if (c.days === null) expect(row.retention_at).toBeNull();
      else expect(Math.abs(new Date(row.retention_at).getTime() - (new Date(row.submitted_at).getTime() + c.days * DAY))).toBeLessThan(5000);
    }
  });

  it("a signature answer's fileId is referenced: the file survives submit, keeps its object, and is retention-stamped", async () => {
    await publish(signatureDef, "sigsub");
    const d = await draft("sigsub");
    const f = await insertFile(d.responseId, "sig");
    const r = await submit(d.resumeToken, { sig: { fileId: f.id, signedAt: "2026-08-23T10:00:00.000Z" } });
    expect(r).toMatchObject({ ok: true, alreadySubmitted: false });
    // not purged as unreferenced — the §5 object's fileId counts as a reference
    expect(await sql`SELECT id FROM files WHERE id = ${f.id}`).toHaveLength(1);
    expect(await objectExists(f.key)).toBe(true);
    const [row] = await sql`SELECT retention_at FROM files WHERE id = ${f.id}`;
    expect(row.retention_at).not.toBeNull(); // stamped from the publish default fileDays
    const [ans] = await sql`SELECT value FROM answers WHERE response_id = ${d.responseId} AND field_id = 'sig'`;
    expect(ans.value).toEqual({ fileId: f.id, signedAt: "2026-08-23T10:00:00.000Z" });
  });

  it("an unreferenced signature file is still purged, and a foreign fileId is never collected", async () => {
    await publish(signatureDef, "sigsub2");
    const mine = await draft("sigsub2");
    const other = await draft("sigsub2");
    const orphan = await insertFile(mine.responseId, "sig");
    const foreign = await insertFile(other.responseId, "sig");
    const r = await submit(mine.resumeToken, { sig: { fileId: foreign.id, signedAt: "2026-08-23T10:00:00.000Z" } });
    expect(r).toMatchObject({ ok: true });
    expect(await sql`SELECT id FROM files WHERE id = ${orphan.id}`).toHaveLength(0); // unreferenced -> purged
    // ownership-checked collection: another response's file is never retention-stamped through my answer
    const [ffile] = await sql`SELECT retention_at FROM files WHERE id = ${foreign.id}`;
    expect(ffile).toBeDefined();
    expect(ffile.retention_at).toBeNull();
    // a signature with no file of its own behind it is no answer at all
    expect(await sql`SELECT id FROM answers WHERE response_id = ${mine.responseId} AND field_id = 'sig'`).toHaveLength(0);
  });

  it("a required signature whose fileId is not this response's file is missing, not signed", async () => {
    const def = { ...signatureDef, fields: signatureDef.fields.map((f) => (f.id === "sig" ? { ...f, required: true } : f)) };
    await publish(def, "sigreq");
    const d = await draft("sigreq");
    const r = await submit(d.resumeToken, { sig: { fileId: "fil_made_up", mode: "draw", signedAt: "2026-08-23T10:00:00.000Z" } });
    expect(r).toMatchObject({ ok: false, code: "required_missing" });
    const [row] = await sql`SELECT status FROM responses WHERE id = ${d.responseId}`;
    expect(row.status).toBe("draft");
  });

  it("purges this response's unreferenced files: ledger row inside the tx, row deleted, object gone", async () => {
    await publish(filesDef, "att");
    const d = await draft("att");
    const kept = await insertFile(d.responseId, "att");
    const orphan = await insertFile(d.responseId, "att");
    expect((await submit(d.resumeToken, { att: [kept.id] })).ok).toBe(true);
    expect(await sql`SELECT id FROM files WHERE id = ${orphan.id}`).toHaveLength(0);
    expect(await sql`SELECT id FROM files WHERE id = ${kept.id}`).toHaveLength(1);
    const [led] = await sql`SELECT kind, target_id, form_id, reason, storage_keys FROM deletion_ledger`;
    expect(led).toMatchObject({ kind: "file", target_id: orphan.id, reason: "unreferenced", storage_keys: [orphan.key] });
    expect(led.form_id).not.toBeNull();
    expect(await objectExists(orphan.key)).toBe(false);
    expect(await objectExists(kept.key)).toBe(true);
  });
});

describe("submit captcha wall", () => {
  beforeEach(resetDb);
  afterEach(() => vi.unstubAllGlobals());

  it("always + no token: captcha_required with zero state change (still a draft)", async () => {
    await publish(filesDef, "cap", { antiSpam: { captcha: "always" } });
    const d = await draft("cap");
    expect(await submit(d.resumeToken, { note: "hi" })).toEqual({ ok: false, code: "captcha_required" });
    const [row] = await sql`SELECT status FROM responses WHERE id = ${d.responseId}`;
    expect(row.status).toBe("draft");
    expect(await sql`SELECT id FROM answers`).toHaveLength(0);
  });

  it("always + verified token: submits", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) })));
    await publish(filesDef, "cap", { antiSpam: { captcha: "always" } });
    const d = await draft("cap");
    const r = await submit(d.resumeToken, { note: "hi" }, { captchaToken: "tok" });
    expect(r).toMatchObject({ ok: true });
  });

  it("on_signal + honeypot-filled + no token: captcha_required", async () => {
    await publish(filesDef, "sig", { antiSpam: { captcha: "on_signal" } });
    const d = await draft("sig");
    expect(await submit(d.resumeToken, { note: "hi" }, { hp: "gotcha" })).toEqual({ ok: false, code: "captcha_required" });
    // and with no signal fired, the same form submits without a token
    const clean = await draft("sig");
    expect((await submit(clean.resumeToken, { note: "hi" })).ok).toBe(true);
  });

  it("test mode + always: submits with no token (preview promise)", async () => {
    await publish(filesDef, "cap", { antiSpam: { captcha: "always" } });
    const d = await draft("cap", true);
    expect((await submit(d.resumeToken, { note: "hi" })).ok).toBe(true);
  });

  it("101 submits within the hour stamp captcha_tripped_at once and write one form.soft_limit audit", async () => {
    const formId = await publish(bareDef, "soft");
    for (let i = 0; i < 100; i++) {
      const d = await createDraft({ formKey: "soft", hidden: {}, utm: {} });
      if ("error" in d) throw new Error(d.error);
      expect((await submit(d.resumeToken, {})).ok).toBe(true);
    }
    const [before] = await sql`SELECT captcha_tripped_at FROM forms WHERE id = ${formId}`;
    expect(before.captcha_tripped_at).toBeNull();
    for (let i = 0; i < 2; i++) {
      const d = await createDraft({ formKey: "soft", hidden: {}, utm: {} });
      if ("error" in d) throw new Error(d.error);
      expect((await submit(d.resumeToken, {})).ok).toBe(true);
    }
    const [after] = await sql`SELECT captcha_tripped_at FROM forms WHERE id = ${formId}`;
    expect(after.captcha_tripped_at).not.toBeNull();
    const audits = await sql`SELECT meta FROM audit_events WHERE action = 'form.soft_limit' AND target_id = ${formId}`;
    expect(audits).toHaveLength(1); // a fresh trip is never re-stamped
    expect(audits[0].meta).toEqual({ perHour: 100 });
  });
});

describe("rightsUrl + public captcha payload", () => {
  beforeEach(resetDb);

  it("the outcome and the idempotent repeat both carry rightsUrl", async () => {
    await publish(filesDef, "att");
    const d = await draft("att");
    const r = await submit(d.resumeToken, { note: "hi" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rightsUrl).toBe(`${env().FORMS_ORIGIN}/rights/${r.rightsToken}`);
    const again = await submit(d.resumeToken, { note: "changed" });
    expect(again).toMatchObject({ ok: true, alreadySubmitted: true, rightsUrl: r.rightsUrl });
  });

  it("forms GET exposes captcha {provider,siteKey,mode} only when the form opts in", async () => {
    await publish(filesDef, "capjson", { antiSpam: { captcha: "on_signal" } });
    await publish(filesDef, "plain");
    const withCap = await (await getForm(new Request("http://localhost/api/public/forms/capjson"), { params: Promise.resolve({ key: "capjson" }) })).json();
    expect(withCap.captcha).toEqual({ provider: "turnstile", siteKey: "site-key", mode: "on_signal" });
    const without = await (await getForm(new Request("http://localhost/api/public/forms/plain"), { params: Promise.resolve({ key: "plain" }) })).json();
    expect(without.captcha).toBeUndefined();
  });
});
