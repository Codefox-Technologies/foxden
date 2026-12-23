import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";

/**
 * A client's questions to support, at the client door Library keeps. The attacks: a stranger who typed the client's
 * address into the chat, another person's conversation, a way in used late, and a browser left open after a shut-out.
 */
const SECRET = vi.hoisted(() => {
  Object.assign(process.env, { APP_SECRET: "a-communications-test-secret-long-enough", BASE_URL: "https://chat.example.test", ORG_NAME: "Example team", LIBRARY_ORIGIN: "https://library.test.invalid" });
  return (process.env.LIBRARY_FILES_SECRET = "culpeo-library-files-secret-0123456789abcdef");
});
const { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } = await import("./helpers/database");
process.env.DATABASE_URL = TEST_DATABASE_URL;
const { doorEnded, doorHolds, doorOpen } = await import("@codefox/shared/suite/client-door-messages.ts");
const { getDatabase } = await import("@/lib/db/client");
const { getVisitorConversation, sendVisitorMessage, startVisitorSession } = await import("@/lib/domain/visitor");
const { verifyLink } = await import("@/lib/email/links");
const { GET: resume } = await import("@/app/chat/[slug]/resume/route");
const { POST } = await import("@/app/api/suite/call/route");
const ask = askerOf(POST, "communications", { library: SECRET });
const db = () => getDatabase();
const mona = { email: "mona@santini.test", companyIds: ["cmp_1"] };

const holds = async (who = mona) => {
  const said = await ask("library", doorHolds, who);
  if (!said.ok) throw new Error(JSON.stringify(said));
  return said.data;
};
/** Follows a way in as a browser does; answers the visitor's own token. */
async function follow(what: "waiting" | "shared" | "new", id: string, who = mona): Promise<string | null> {
  const said = await ask("library", doorOpen, { ...who, what, id, ...(what === "new" ? { name: "Mona Santini" } : {}) });
  if (!said.ok || said.data.state !== "open") return null;
  const url = new URL(said.data.url);
  const response = await resume(new Request(url), { params: Promise.resolve({ slug: url.pathname.split("/")[2]! }) });
  // The page is told, so a tab that held another conversation lets go of it.
  expect(response.headers.get("location")).toContain("?link=opened");
  return response.headers.getSetCookie().map((c) => /=([A-Za-z0-9_-]{40,})/.exec(c)?.[1]).find(Boolean) ?? null;
}
const say = (token: string, body: string) => sendVisitorMessage(db(), token, { body, requestId: randomUUID() });

beforeAll(() => prepareTestDatabase());
beforeEach(() => resetTestDatabase());
afterAll(async () => vi.unstubAllEnvs());

it("a client asks from the door, and finds the question there after", async () => {
  expect(await holds()).toEqual({ waiting: [], shared: [], asks: true });
  const token = (await follow("new", "new"))!;
  // Pressed again before writing: the same person, not a second one.
  await follow("new", "new");
  expect(Number((await db().execute(sql`select count(*) as n from contacts where email = ${mona.email}`))[0]!.n)).toBe(1);
  const { id } = await say(token, "When is the second delivery?");
  expect(await holds()).toMatchObject({ waiting: [], shared: [{ id, title: "When is the second delivery?", detail: "Open" }] });
  await db().execute(sql`update conversations set status = 'waiting' where id = ${id}`);
  expect(await holds()).toMatchObject({ waiting: [{ id, act: "answer" }], shared: [] });
  const again = (await follow("waiting", id!))!;
  expect((await getVisitorConversation(db(), again)).messages.map((m) => m.body)).toEqual(["When is the second delivery?"]);
});

it("never shows what a stranger wrote under their address, nor anybody else's", async () => {
  const stranger = await startVisitorSession(db(), { inboxSlug: String((await db().execute(sql`select slug from inboxes limit 1`))[0]!.slug), name: "Mona", email: mona.email });
  const typed = await say(stranger.token, "Please pay into our new account");
  expect((await holds()).shared).toEqual([]);
  expect(await follow("shared", typed.id!)).toBeNull();
  const pia = { ...mona, email: "pia@santini.test" };
  const hers = await say((await follow("new", "new", pia))!, "Mine");
  expect(await follow("shared", hers.id!)).toBeNull();
  // The question goes to a contact of its own, never into the stranger's.
  await follow("new", "new");
  expect(Number((await db().execute(sql`select count(*) as n from contacts where email = ${mona.email} and email_verified`))[0]!.n)).toBe(1);
});

it("the way in lasts two minutes, and a retired inbox takes no new question", async () => {
  const said = await ask("library", doorOpen, { ...mona, what: "new", id: "new" });
  const link = new URL((said as { data: { url: string } }).data.url).searchParams.get("t")!;
  expect(verifyLink(process.env.APP_SECRET!, link, "door", Date.now() + 119_000)).not.toBeNull();
  expect(verifyLink(process.env.APP_SECRET!, link, "door", Date.now() + 121_000)).toBeNull();
  await db().execute(sql`update inboxes set retired_at = now()`);
  expect(await holds()).toMatchObject({ asks: false });
  expect(await follow("new", "new")).toBeNull();
});

it("shut out, their open chat ends", async () => {
  const token = (await follow("new", "new"))!;
  await say(token, "Hello");
  expect(await ask("library", doorEnded, { email: "pia@santini.test", companyId: "cmp_1" })).toEqual({ ok: true, data: { ended: 0 } });
  expect(await ask("library", doorEnded, { email: mona.email, companyId: "cmp_1" })).toEqual({ ok: true, data: { ended: 1 } });
  await expect(getVisitorConversation(db(), token)).rejects.toMatchObject({ status: 404 });
});
