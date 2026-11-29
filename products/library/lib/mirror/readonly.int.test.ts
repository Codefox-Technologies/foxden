/**
 * A mirrored page refuses every write (§5.7, §12), whoever asks: here an admin who manages the space
 * and a member given `edit` in it, so no refusal is for want of a right. The editor gets no live doc,
 * and the write path, MCP's save_page (a doc, a file, a new page), uploads (a new copy, a new file
 * page, an image, an upload link), rename, moves within and between spaces, trash, restore, restoring
 * and naming a version and the AI setting are each refused, and each refusal says where the page lives.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { collabTokenFor, canEditLive } from "@/lib/collab/page-token";
import { getDb } from "@/lib/db/client";
import { pages, versions } from "@/lib/db/schema";
import { mintUpload } from "@/lib/files/transfer";
import { uploadDocImage, uploadFilePage, uploadFileVersion } from "@/lib/files/upload";
import { newId } from "@/lib/ids";
import type { McpCtx } from "@/lib/mcp/auth";
import { handleMcpMessage } from "@/lib/mcp/server";
import { libraryToolset } from "@/lib/mcp/tools";
import { getPage } from "@/lib/pages/queries";
import { createPage, movePage, renamePage, restorePage, trashPage } from "@/lib/pages/write";
import { canEditPages, getSpace, MirroredError } from "@/lib/spaces/access";
import { setAiWritesDirectly, setMemberRight } from "@/lib/spaces/write";
import { makePdf } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { moveToSpace } from "@/lib/write/move";
import { nameVersion } from "@/lib/write/versions";
import { restoreVersion, writePage } from "@/lib/write/write";
import { mirrorDeps, mirroredSpace, mirrorNow, removeTemp, Upstream } from "./test-fixtures";

const db = () => getDb();
const WHERE = /docs\/guide\.md in .*upstream \(main\)\. Edit it there/;
const SPACE_WHERE = /This space mirrors .*upstream \(main\): its pages are edited in git/;
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
const bytes = (b: Buffer) => (async function* () { yield b; })();

let admin: Awaited<ReturnType<typeof seedPerson>>;
let editor: Awaited<ReturnType<typeof seedPerson>>;
let space: { id: string; slug: string };
let other: { id: string };
let guide: { id: string };
let deck: { id: string };
let folder: { id: string };
let elsewhere: { id: string };
const up = new Upstream();
const deps = mirrorDeps();

beforeAll(async () => {
  const org = await seedOrg();
  admin = await seedPerson(org, { role: "admin" });
  editor = await seedPerson(org);
  up.write("docs/guide.md", "# Guide\n\nHow it works.\n");
  up.write("docs/deck.pdf", makePdf(["A deck"]));
  up.push("Docs", { name: "Ada", email: admin.email }, "2026-09-01T10:00:00Z");
  space = await mirroredSpace(admin, up.bare, ["docs/**"]);
  // Letting the editor read the mirrored files is §5.7's choice, made here.
  await setMemberRight(db(), admin, space.id, editor.id, "edit", { mirrorReadersChosen: true });
  await mirrorNow(space.id, deps);
  const all = await db().select().from(pages).where(eq(pages.spaceId, space.id));
  guide = all.find((p) => p.title === "Guide")!;
  deck = all.find((p) => p.title === "deck.pdf")!;
  folder = all.find((p) => p.title === "docs")!;
  other = await seedSpace(org, { visibility: "org", members: [[admin.id, "manage"], [editor.id, "edit"]] });
  elsewhere = await createPage(db(), admin, { spaceId: other.id, title: "Elsewhere" });
});

afterAll(removeTemp);

const people = () => [["the manager who manages it", admin], ["a member with edit", editor]] as const;

describe.each([0, 1])("a mirrored page refuses every write from %#", (i) => {
  const who = () => people()[i]![1];
  const actor = () => ({ id: who().id, kind: "person" as const });
  const at = () => ({ actor: actor(), organisationId: who().organisationId });

  it("in the shell: its space and pages draw no way to change them", async () => {
    const view = (await getSpace(db(), who(), { id: space.id }))!;
    expect(view.right).not.toBe("read");
    expect(canEditPages(view)).toBe(false);
    const page = (await getPage(db(), who(), guide.id))!;
    expect(canEditLive(page)).toBe(false);
  });

  it("the editor: no live doc, so no token at all", async () => {
    expect(await collabTokenFor(db(), who(), guide.id)).toBeNull();
  });

  it("the write path, a version's restore and its name", async () => {
    const write = await writePage({ ...at(), pageId: guide.id, baseVersion: 1, markdown: "# Guide\n\nChanged here.\n", channel: "import", idempotencyKey: newId("job") });
    expect(write).toMatchObject({ ok: false, reason: "mirrored", message: expect.stringMatching(WHERE) });
    expect(await restoreVersion({ ...at(), pageId: guide.id, version: 1, baseVersion: 1, idempotencyKey: newId("job") })).toMatchObject({ ok: false, reason: "mirrored" });
    expect(await nameVersion({ ...at(), pageId: guide.id, version: 1, name: "Sent" })).toMatchObject({ ok: false, reason: "mirrored", message: expect.stringMatching(WHERE) });
  });

  it("uploads: a new copy, an image, an upload link, a new file page", async () => {
    expect(await uploadFileVersion({ ...at(), pageId: deck.id, fileName: "deck.pdf", body: bytes(makePdf(["Another"])) }, { store: deps.store })).toMatchObject({ ok: false, reason: "mirrored" });
    expect(await uploadDocImage({ ...at(), pageId: guide.id, body: bytes(PNG) }, { store: deps.store })).toMatchObject({ ok: false, reason: "mirrored", message: expect.stringMatching(WHERE) });
    expect(await mintUpload(db(), { ...at(), pageId: deck.id, baseVersion: 1, fileName: "deck.pdf" })).toMatchObject({ ok: false, reason: "mirrored" });
    expect(await uploadFilePage({ actor: { ...who(), kind: "person" }, spaceId: space.id, fileName: "new.pdf", body: bytes(makePdf(["New"])) }, { store: deps.store })).toMatchObject({
      ok: false,
      reason: "mirrored",
      message: expect.stringMatching(SPACE_WHERE),
    });
  });

  it("the tree: a new page, rename, move, trash and restore", async () => {
    const refused = (p: Promise<unknown>) => expect(p).rejects.toSatisfy((e: unknown) => e instanceof MirroredError && SPACE_WHERE.test((e as Error).message));
    await refused(createPage(db(), who(), { spaceId: space.id, title: "New" }));
    await refused(renamePage(db(), who(), guide.id, "Renamed"));
    await refused(movePage(db(), who(), guide.id, { parentId: null }));
    await refused(trashPage(db(), who(), guide.id));
    // The mirror trashed nothing yet; a page in the trash is refused its restore the same way.
    await db().update(pages).set({ trashedAt: new Date() }).where(eq(pages.id, folder.id));
    try {
      await refused(restorePage(db(), who(), folder.id));
    } finally {
      await db().update(pages).set({ trashedAt: null }).where(eq(pages.id, folder.id));
    }
  });

  it("moves between spaces: never out of the mirror, never into it", async () => {
    expect(await moveToSpace({ person: { ...who(), kind: "person" }, pageId: guide.id, spaceId: other.id, withHistory: true, waitMs: 0 })).toMatchObject({ ok: false, reason: "mirrored", message: expect.stringMatching(WHERE) });
    expect(await moveToSpace({ person: { ...who(), kind: "person" }, pageId: elsewhere.id, spaceId: space.id, withHistory: true, waitMs: 0 })).toMatchObject({ ok: false, reason: "mirrored", message: expect.stringMatching(SPACE_WHERE) });
  });

  it("MCP's save_page: a doc, a file, and a new page in the space; read_page says where it lives", async () => {
    const ctx: McpCtx = { user: { id: who().id, organisationId: who().organisationId, role: who().role, kind: "person", name: who().name }, keyRef: "key_test", sessionId: `mcs_${newId("usr").slice(4)}` };
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, ctx, libraryToolset);
      const r = res!.result as McpToolResult;
      return { isError: r.isError, data: (r.structuredContent ?? {}) as Record<string, any> };
    };
    const update = await call("save_page", { page_id: guide.id, base_version: 1, markdown: "# Guide\n\nFrom an AI.\n", idempotency_key: newId("job") });
    expect(update).toMatchObject({ isError: true, data: { error: "mirrored", message: expect.stringMatching(WHERE) } });
    const file = await call("save_page", { page_id: deck.id, base_version: 1, file_name: "deck.pdf", content_base64: makePdf(["AI deck"]).toString("base64"), idempotency_key: newId("job") });
    expect(file).toMatchObject({ isError: true, data: { error: "mirrored" } });
    const create = await call("save_page", { space: space.id, title: "From AI", base_version: null, markdown: "Hello.\n", idempotency_key: newId("job") });
    expect(create).toMatchObject({ isError: true });
    const spaces = await call("list_spaces", {});
    expect(spaces.data.spaces.find((s: { id: string }) => s.id === space.id)).toMatchObject({ kind: "mirrored", can_save: false });
    const read = await call("read_page", { page_id: guide.id });
    expect(read.data).toMatchObject({ text: "# Guide\n\nHow it works.\n", mirrored_from: { path: "docs/guide.md", branch: "main", commit: expect.stringMatching(/^[0-9a-f]{40}$/) } });
    expect(await db().select().from(pages).where(eq(pages.title, "From AI"))).toEqual([]);
  });

  it("nothing above wrote a version", async () => {
    const all = await db().select({ number: versions.number }).from(versions).where(eq(versions.pageId, guide.id));
    expect(all).toHaveLength(1);
  });
});

it("the AI setting is refused in a mirrored space", async () => {
  await expect(setAiWritesDirectly(db(), admin, space.id, true)).rejects.toThrow(/takes no writes/);
});
