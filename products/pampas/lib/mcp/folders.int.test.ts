import { beforeEach, expect, it } from "vitest";
import type { FileWrite } from "@codefox/shared/mcp/files.ts";
import { POST } from "@/app/api/suite/tools/route";
import { sql } from "@/lib/db/client";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { resetDb } from "@/lib/test/db";
import { pampasFolders } from "./folders";
import { handleToolRequest, type McpKeyCtx } from "./server";

/**
 * A form as a file, against real forms: a question keeps its identity through any edit, so its answers stay with it;
 * a form that changed is never overwritten; and nobody reaches the files but through the gateway's token.
 */
const ctx = { key: { id: "codefox_gateway", label: "Gateway", createdBy: "usr_1", scope: "readwrite" } } as McpKeyCtx;

const files = async <T>(verb: string, args: Record<string, unknown>): Promise<T> => {
  const answer = await handleToolRequest({ method: `files/${verb}`, params: { folder: "forms", ...args } }, ctx, [], [], {}, { folders: pampasFolders });
  return (answer.result as { structuredContent: T }).structuredContent;
};
const read = () => files<{ text: string; revision: string }>("read", { name: "pulse" });
const remove = (name: string, folder = "forms") => files<{ ok: boolean; message?: string }>("remove", { folder, name, confirm: name });
const write = (text: string, revision: string | null) => files<FileWrite>("write", { name: "pulse", text, revision });
const formId = async () => (await sql`SELECT id FROM forms WHERE key = 'pulse'`)[0]!.id as string;
const fieldIds = async () => (await sql`SELECT working_definition FROM forms WHERE key = 'pulse'`)[0]!.working_definition.fields.map((f: { id: string }) => f.id) as string[];

const FILE = `name: Pulse
fields:
  - label: How was it?
    options: [Good, Bad]
    required: true
  - label: Anything else?
    type: long_text
`;

const publish = async () => publishForm(await formId(), { type: "system" }, { retention: { responseDays: 365 } });

async function answer(): Promise<string> {
  const draft = await createDraft({ formKey: "pulse", hidden: {}, utm: {} });
  if ("error" in draft) throw new Error(draft.error);
  await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${draft.responseId}`;
  const sent = await submitDraft(draft.resumeToken, { answers: { how_was_it: "good" } }, { nowDate: "2026-12-22" });
  if (!sent.ok) throw new Error(sent.code);
  return sent.responseId;
}

beforeEach(async () => {
  await resetDb();
  await sql`INSERT INTO users (id, name, email) VALUES ('usr_1', 'Ada', 'ada@example.com')`;
});

it("a question keeps its answers however its file is edited, and only publishing changes what people see", async () => {
  expect(await write(FILE, null)).toMatchObject({ ok: true, name: "pulse" });
  await publish();
  const responseId = await answer();
  const [first, second] = await fieldIds();

  // Reworded, with a new question and the old ones the other way round.
  const was = await read();
  const reworded = `name: Pulse
fields:
  - label: What else should we know?
    key: anything_else
    type: long_text
  - label: Would you come again?
    key: again
    type: yes_no
  - label: How did it go?
    key: how_was_it
    options: { good: Very well, bad: Badly }
    required: true
`;
  expect(await write(reworded, was.revision)).toMatchObject({ ok: true });
  expect(await fieldIds()).toEqual([second, "again", first]);
  expect((await sql`SELECT field_id, value FROM answers WHERE response_id = ${responseId} AND field_key = 'how_was_it'`)[0]).toMatchObject({ field_id: first, value: "good" });
  const [live] = await sql`SELECT v.definition FROM forms f JOIN form_versions v ON v.id = f.published_version_id WHERE f.key = 'pulse'`;
  expect(live!.definition.fields.map((f: { label: string }) => f.label)).toEqual(["How was it?", "Anything else?"]);

  // A key with answers cannot move, and a question that may be an old one reworded is asked about, never guessed.
  const now = await read();
  expect(await write(now.text.replace("key: how_was_it", "key: verdict"), now.revision)).toMatchObject({ ok: false, code: "invalid", problems: [{ line: expect.any(Number) }] });
  expect(await write(now.text.replace("label: How did it go?\n    key: how_was_it", "label: Your verdict"), now.revision)).toMatchObject({ ok: false, code: "invalid", problems: [{ message: expect.stringContaining('"how_was_it"') }] });
  expect(await read()).toEqual(now);
});

it("with answers in, an option reworded and an old question's key are asked about, and what goes is said", async () => {
  await write(FILE, null);
  await publish();
  await answer();
  const was = await read();

  // A list of words cannot say which option "Great" was; its id does.
  const list = was.text.replace(/options:\n +good: Good\n +bad: Bad/, "options: [Great, Bad]");
  expect(await write(list, was.revision)).toMatchObject({ ok: false, code: "invalid", problems: [{ line: expect.any(Number), message: expect.stringContaining('"Good" (good)') }] });
  const gone = was.text.slice(0, was.text.indexOf("  - label: Anything else?")) + was.text.slice(was.text.indexOf("thank_you:"));
  const swapped = await write(gone.replace("good: Good", "great: Great"), was.revision);
  expect(swapped).toMatchObject({ ok: true, notes: expect.arrayContaining([expect.stringContaining('"Good" (how_was_it)'), expect.stringContaining("Anything else?")]) });
  await publish();

  // The question taken out keeps its key: another may not have it, and it comes back as it was, or when the file names both.
  const now = await read();
  const add = (question: string) => now.text.replace("thank_you:", `  - ${question}\nthank_you:`);
  expect(await write(add("{ label: Your phone, key: anything_else }"), now.revision)).toMatchObject({ ok: false, code: "invalid", problems: [{ line: expect.any(Number), message: expect.stringContaining("another key") }] });
  expect(await write(add("{ label: More?, key: anything_else, id: anything_else, type: long_text }"), now.revision)).toMatchObject({ ok: true });
  const back = await read();
  expect(await write(back.text.replace("type: long_text", "type: number"), back.revision)).toMatchObject({ ok: true, notes: expect.arrayContaining([expect.stringContaining("anything_else from long_text to number")]) });
});

it("a delete never takes what no file holds, nor a change it did not see", async () => {
  await write(FILE, null);
  const { revision } = await read();
  await sql`UPDATE forms SET settings = '{"antiSpam":{"captcha":"always"}}', allowed_origins = '{https://a.example}'`;
  await sql`INSERT INTO destinations (id, form_id, type) VALUES ('dst_1', ${await formId()}, 'webhook')`;
  expect(await remove("pulse")).toMatchObject({ ok: false, message: expect.stringMatching(/captcha.*https:\/\/a\.example.*1 destination/) });
  await sql`UPDATE forms SET settings = '{}', allowed_origins = '{}'`;
  await sql`DELETE FROM destinations`;

  const [forms, themes] = pampasFolders as unknown as Array<{ remove(ctx: McpKeyCtx, name: string, at: { revision: string | null }): Promise<{ ok: boolean }> }>;
  await write(FILE.replace("Anything else?", "More?"), revision);
  expect(await forms!.remove(ctx, "pulse", { revision })).toMatchObject({ ok: false, code: "refused" });
  expect(await forms!.remove(ctx, "pulse", { revision: (await read()).revision })).toEqual({ ok: true });

  // A copied theme still says the first one's name, and gets its own.
  const theme = (args: object) => files<{ text: string; revision: string }>("read", { folder: "themes", ...args });
  await files("write", { folder: "themes", name: "brand", text: 'name: Brand\naccent: "#112233"\n', revision: null });
  const brand = await theme({ name: "brand" });
  expect(await files("write", { folder: "themes", name: "brand-2", text: brand.text, revision: null })).toMatchObject({ ok: true, name: "brand-2", notes: [expect.stringContaining("Brand 2")] });
  await files("write", { folder: "themes", name: "brand", text: brand.text.replace("112233", "445566"), revision: brand.revision });
  expect(await themes!.remove(ctx, "brand", { revision: brand.revision })).toMatchObject({ ok: false, code: "refused" });
  expect(await themes!.remove(ctx, "brand", { revision: null })).toEqual({ ok: true });
  expect((await theme({ name: "brand-2" })).text).toContain("112233");
});

it("a form that changed since it was read is never overwritten, and the same text saves nothing", async () => {
  await write(FILE, null);
  const mine = await read();
  expect(await write(mine.text, mine.revision)).toEqual({ ok: true, name: "pulse", revision: mine.revision, notes: [] });

  // Someone else renames it: the name is not in the definition's revision, and counts all the same.
  expect(await write(mine.text.replace("name: Pulse", "name: Their pulse"), mine.revision)).toMatchObject({ ok: true });
  const theirs = await read();
  for (const revision of [mine.revision, null]) {
    expect(await write(mine.text.replace("Anything else?", "More?"), revision)).toMatchObject({ ok: false, code: "conflict" });
  }
  expect(await read()).toEqual(theirs);

  // Two at once from the same reading: one is saved.
  const both = await Promise.all(["One", "Two"].map((word) => write(theirs.text.replace("Anything else?", word), theirs.revision)));
  expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
});

it("a copy named with hyphens, as an older form may be, is saved under the key a new form can have", async () => {
  await write(FILE, null);
  await sql`UPDATE forms SET key = 'site-surveys'`;
  const { text } = await files<{ text: string }>("read", { name: "site-surveys" });
  const copy = () => files<FileWrite>("write", { name: "site-surveys-2", text, revision: null });
  expect(await copy()).toMatchObject({ ok: true, name: "site_surveys_2" });
  expect(await copy()).toMatchObject({ ok: false, code: "conflict", problems: [{ message: expect.stringContaining("site_surveys_2.yaml") }] });
  expect((await sql`SELECT key FROM forms ORDER BY key`).map((f) => f.key).sort()).toEqual(["site-surveys", "site_surveys_2"]);
});

it("the files are reached with the gateway's token alone", async () => {
  await write(FILE, null);
  for (const [verb, args] of [["list", {}], ["read", { name: "pulse" }], ["write", { name: "pulse", text: FILE, revision: null }], ["remove", { name: "pulse", confirm: "pulse" }]] as const) {
    for (const bearer of [null, "Bearer pfk_0123456789abcdef0123456789abcdef"]) {
      const res = await POST(new Request("https://forms.test/api/suite/tools", {
        method: "POST",
        headers: { "content-type": "application/json", ...(bearer ? { authorization: bearer } : {}) },
        body: JSON.stringify({ method: `files/${verb}`, params: { folder: "forms", ...args } }),
      }));
      expect(res.status).toBe(401);
      expect(await res.text()).not.toContain("How was it?");
    }
  }
});
