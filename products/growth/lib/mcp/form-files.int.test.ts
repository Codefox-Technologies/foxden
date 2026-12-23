import { afterAll, beforeEach, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { FileWrite } from "@codefox/shared/mcp/files.ts";
import { POST } from "@/app/api/suite/tools/route";
import { closeDb, getDb } from "@/lib/db/client";
import { destinations, formChanges, forms, topics, users } from "@/lib/db/schema";
import { closeOwner, resetDb } from "@/lib/test/db";
import { growthFolders } from "./folders";
import { handleMcpMessage } from "./server";
import type { McpCtx } from "./suite-auth";

let ctx: McpCtx;

const files = async <T>(verb: string, args: Record<string, unknown>): Promise<T> => {
  const answer = await handleMcpMessage({ method: `files/${verb}`, params: { folder: "forms", ...args } }, ctx, [], {}, { folders: growthFolders });
  return (answer.result as { structuredContent: T }).structuredContent;
};
const read = (name: string) => files<{ text: string; revision: string }>("read", { name });
const write = (name: string, text: string, revision: string | null) => files<FileWrite>("write", { name, text, revision });
const row = async () => (await getDb().select().from(forms))[0]!;

beforeEach(async () => {
  await resetDb();
  const [manager] = await getDb().insert(users).values({ id: "usr_manager", email: "tamsin@growth.test", name: "Tamsin Reed", role: "admin" }).returning();
  ctx = { user: manager!, keyRef: "foxden_gateway" };
});
afterAll(async () => {
  await closeOwner();
  await closeDb();
});

it("while the hold is on, a new form is off and a live form's change waits for a person", async () => {
  expect(await write("trade", "tags: [trade]\n", null)).toMatchObject({ ok: true, name: "trade" });
  expect((await row()).switchedOffAt).not.toBeNull();

  const pampasForm = { key: "gf_trade", title: "Trade", version: 1, address: "https://forms.test/f/gf_trade" };
  await getDb().update(forms).set({ switchedOffAt: null, askedAt: null, askedBy: null, pampasForm });
  await getDb().insert(destinations).values({ id: "dst_1", kind: "slack", name: "#marketing", addressSealed: "sealed", addressHint: "hooks.slack.com" });
  const file = await read("trade");
  expect(await write("trade", `${file.text}allowed_sites: [https://www.example.com]\n`, file.revision)).toMatchObject({ ok: true, revision: file.revision });
  expect(await write("trade", `${file.text}post_signups_in: ["#marketing"]\n`, file.revision)).toMatchObject({ ok: false, code: "refused" });
  expect(await write("trade", `${file.text}starts_as: { title: Another heading }\n`, file.revision)).toMatchObject({ ok: false, code: "refused" });
  expect(await row()).toMatchObject({ allowedOrigins: [], signupDestinationIds: [], tags: ["trade"] });
  expect(await getDb().select({ fields: formChanges.fields }).from(formChanges)).toEqual([{ fields: ["allowedOrigins"] }]);
});

it("a form that changed since it was read is not overwritten, and the same text saves nothing", async () => {
  await write("trade", "tags: [trade]\n", null);
  const file = await read("trade");
  expect(await write("trade", file.text, file.revision)).toEqual({ ok: true, name: "trade", revision: file.revision, notes: [] });
  await getDb().update(forms).set({ tags: ["trade", "spring"], updatedAt: new Date(Date.now() + 1000) }).where(eq(forms.name, "Trade"));
  for (const revision of [file.revision, null]) {
    expect(await write("trade", file.text.replace("name: Trade", "name: Retail"), revision)).toMatchObject({ ok: false, code: "conflict" });
  }
  expect(await row()).toMatchObject({ name: "Trade", tags: ["trade", "spring"] });
});

it("a topic renamed since the file was read is a changed file, so its old name never moves the form to another topic", async () => {
  await getDb().insert(topics).values({ id: "top_b", name: "Offers" });
  await write("trade", "topic: Offers\n", null);
  const file = await read("trade");
  await getDb().update(topics).set({ name: "Deals" }).where(eq(topics.id, "top_b"));
  await getDb().insert(topics).values({ id: "top_c", name: "Offers" });
  expect(await write("trade", `${file.text}tags: [x]\n`, file.revision)).toMatchObject({ ok: false, code: "conflict" });
  const now = await read("trade");
  expect(now.text).toContain("topic: Deals");
  expect(await write("trade", `${now.text}tags: [x]\n`, now.revision)).toMatchObject({ ok: true });
  expect((await row()).topicIds).toEqual(["top_b"]);
});

it("only the gateway's token opens the files", async () => {
  for (const authorization of ["", "Bearer usr_manager"]) {
    const answer = await POST(new Request("http://localhost/api/suite/tools", {
      method: "POST", headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
      body: JSON.stringify({ method: "files/list", params: { folder: "forms" } }),
    }));
    expect(answer.status).toBe(401);
  }
});
