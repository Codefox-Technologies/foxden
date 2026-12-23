import { beforeEach, expect, it } from "vitest";
import type { FileWrite } from "@codefox/shared/mcp/files.ts";
import { sql } from "@/lib/db/client";
import { publishForm } from "@/lib/forms/publish";
import { pampasFolders } from "@/lib/mcp/folders";
import { handleToolRequest, type McpKeyCtx } from "@/lib/mcp/server";
import { resetDb } from "@/lib/test/db";
import { createDraft } from "./drafts";
import { findResponsesByPerson } from "./search";
import { submitDraft } from "./submit";

/**
 * Searching a person across every form: their name, address or company finds what they filled in, and
 * never a draft, a deleted response, a test one or one held as spam, which the suite's search would otherwise show.
 */
const ctx = { key: { id: "codefox_gateway", label: "Gateway", createdBy: "usr_1", scope: "readwrite" } } as McpKeyCtx;

const FILE = (name: string) => `name: ${name}
fields:
  - label: Your name
    required: true
  - label: Company
`;

async function form(key: string): Promise<void> {
  const answer = await handleToolRequest({ method: "files/write", params: { folder: "forms", name: key, text: FILE(key), revision: null } }, ctx, [], [], {}, { folders: pampasFolders });
  expect((answer.result as { structuredContent: FileWrite }).structuredContent).toMatchObject({ ok: true });
  const [{ id }] = await sql`SELECT id FROM forms WHERE key = ${key}`;
  await publishForm(id as string, { type: "system" }, { retention: { responseDays: 365 } });
}

async function draft(key: string): Promise<{ responseId: string; resumeToken: string }> {
  const made = await createDraft({ formKey: key, hidden: {}, utm: {} });
  if ("error" in made) throw new Error(made.error);
  await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${made.responseId}`;
  return made;
}

async function answer(key: string, name: string, company: string): Promise<string> {
  const made = await draft(key);
  const sent = await submitDraft(made.resumeToken, { answers: { your_name: name, company } }, { nowDate: "2026-12-22" });
  if (!sent.ok) throw new Error(sent.code);
  return sent.responseId;
}

const ids = async (q: string) => (await findResponsesByPerson(q, 20)).map((hit) => hit.id).sort();

beforeEach(async () => {
  await resetDb();
  await sql`INSERT INTO users (id, name, email) VALUES ('usr_1', 'Ada', 'ada@example.com')`;
});

it("finds what a person filled in, in any form, by name, company, verified address or invitation", async () => {
  await form("intake");
  await form("feedback");
  const first = await answer("intake", "Willem Apex", "Harbour Lane Ltd");
  const second = await answer("feedback", "Somebody Else", "harbour lane ltd");
  const third = await answer("feedback", "Third Person", "Other Co");
  await sql`UPDATE responses SET verified_email = 'willem@apex.test', verified_at = now() WHERE id = ${third}`;

  expect(await ids("willem apex")).toEqual([first]);
  expect(await ids("Harbour Lane")).toEqual([first, second].sort());
  expect(await ids("WILLEM@apex")).toEqual([third]);
  const [hit] = await findResponsesByPerson("Willem Apex", 20);
  expect(hit).toMatchObject({ formName: "intake", answer: { fieldKey: "your_name", text: "Willem Apex" } });
  // A wildcard is a letter, and one letter is no search.
  expect(await ids("%%")).toEqual([]);
  expect(await ids("W")).toEqual([]);
});

it("never finds a draft, a deleted response, a test one or one held as spam", async () => {
  await form("intake");
  const kept = await answer("intake", "Willem Apex", "Apex");
  const deleted = await answer("intake", "Willem Apex", "Apex");
  const spam = await answer("intake", "Willem Apex", "Apex");
  const test = await answer("intake", "Willem Apex", "Apex");
  const unsent = await draft("intake");
  await sql`UPDATE responses SET deleted_at = now() WHERE id = ${deleted}`;
  await sql`UPDATE responses SET suspected_spam = true WHERE id = ${spam}`;
  await sql`UPDATE responses SET test_mode = true WHERE id = ${test}`;
  await sql`UPDATE responses SET verified_email = 'willem@apex.test' WHERE id = ${unsent.responseId}`;

  expect(await ids("Willem Apex")).toEqual([kept]);
  expect(await ids("willem@apex.test")).toEqual([]);
});
