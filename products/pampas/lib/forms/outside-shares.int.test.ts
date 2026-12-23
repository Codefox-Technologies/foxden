import { beforeEach, expect, it } from "vitest";
import type { FileWrite } from "@codefox/shared/mcp/files.ts";
import { sql } from "@/lib/db/client";
import { pampasFolders } from "@/lib/mcp/folders";
import { handleToolRequest, type McpKeyCtx } from "@/lib/mcp/server";
import { resetDb } from "@/lib/test/db";
import { readOutsideShares, stopOutsideShare } from "./outside-shares";
import { publishForm } from "./publish";

const ctx = { key: { id: "codefox_gateway", label: "Gateway", createdBy: "usr_1", scope: "readwrite" } } as McpKeyCtx;
const by = { email: "ada@example.com", name: "Ada" };

async function form(key: string, publish: boolean): Promise<string> {
  const answer = await handleToolRequest({ method: "files/write", params: { folder: "forms", name: key, text: `name: ${key}\nfields:\n  - label: Your name\n`, revision: null } }, ctx, [], [], {}, { folders: pampasFolders });
  expect((answer.result as { structuredContent: FileWrite }).structuredContent).toMatchObject({ ok: true });
  const [{ id }] = await sql`SELECT id FROM forms WHERE key = ${key}`;
  if (publish) await publishForm(id as string, { type: "user", id: "usr_1" }, { retention: { responseDays: 365 } });
  return id as string;
}

beforeEach(async () => {
  await resetDb();
  await sql`INSERT INTO users (id, name, email) VALUES ('usr_1', 'Ada', 'ada@example.com')`;
});

it("lists the forms that take answers, and closes one for an Owner, once", async () => {
  const open = await form("intake", true);
  await form("draft", false);
  const closed = await form("closed", true);
  await sql`UPDATE forms SET status = 'closed' WHERE id = ${closed}`;

  const read = await readOutsideShares(2_000);
  expect(read.total).toBe(1);
  expect(read.entries).toMatchObject([{ id: open, kind: "public_form", title: "intake", sharedBy: "Ada", people: null, until: null, manage: `/forms/${open}/share` }]);
  expect(read.entries[0]).not.toHaveProperty("lastOpenedAt");

  expect(await stopOutsideShare({ v: 1, app: "pampas", kind: "public_form", id: open, by })).toBe("stopped");
  expect((await sql`SELECT status FROM forms WHERE id = ${open}`)[0]!.status).toBe("closed");
  // A second press, a form already closed, a draft and one that does not exist: nothing changes, nothing more is logged.
  expect(await stopOutsideShare({ v: 1, app: "pampas", kind: "public_form", id: open, by })).toBe("already");
  expect(await stopOutsideShare({ v: 1, app: "pampas", kind: "public_form", id: closed, by })).toBe("already");
  expect(await stopOutsideShare({ v: 1, app: "pampas", kind: "public_form", id: "frm_nobody", by })).toBe("already");
  expect(await stopOutsideShare({ v: 1, app: "pampas", kind: "room", id: open, by })).toBe("refused");
  const logged = await sql`SELECT actor_type, actor_id, target_id, meta ->> 'via' AS via FROM audit_events WHERE action = 'form.unpublish'`;
  expect([...logged]).toEqual([{ actor_type: "user", actor_id: "usr_1", target_id: open, via: "codefox-admin" }]);
  expect((await readOutsideShares(2_000)).entries).toEqual([]);
});

it("leaves out a form whose closing day has passed, and says when an open one closes", async () => {
  const id = await form("dated", true);
  const set = (closeAt: string) => sql`UPDATE form_versions SET definition = jsonb_set(definition, '{settings,closing}', jsonb_build_object('closeAt', ${closeAt}::text)) WHERE form_id = ${id}`;
  await set("2099-01-01T00:00:00.000Z");
  expect((await readOutsideShares(2_000)).entries).toMatchObject([{ id, until: "2099-01-01T00:00:00.000Z" }]);
  await set("2020-01-01T00:00:00.000Z");
  expect((await readOutsideShares(2_000)).entries).toEqual([]);
});
