/**
 * Verifying an outsider's address (lib/outsiders/verify.ts, design §16): a six-digit code, kept as a keyed
 * digest and queued sealed, good for its minutes, its tries and once; asking again replaces it; and the
 * hourly limits by address and by link.
 */
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { jobOutbox, pages, shareCodes, shares, spaces, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { openFromMail } from "./secrets";
import { checkCode, normaliseAddress, requestCode } from "./verify";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

const db = () => getDb();
let share: { id: string; organisationId: string };
/** An address of this test's own: the limits count by address across runs of the same database. */
const at = (name: string) => `${name}.${share.id.slice(4).toLowerCase()}@apex.test`;

beforeEach(async () => {
  const org = await seedOrg();
  const editor = await seedPerson(org);
  const space = await seedSpace(org, { members: [[editor.id, "manage"]] });
  await db().update(spaces).set({ allowOutsideSharing: true }).where(eq(spaces.id, space.id));
  const pageId = newId("pge");
  await db().insert(pages).values({ id: pageId, organisationId: org.id, spaceId: space.id, sortKey: "a0", kind: "doc", title: "Board pack" });
  const versionId = newId("ver");
  await db().insert(versions).values({ id: versionId, organisationId: org.id, pageId, number: 1, markdown: "# Pack", authorIds: [editor.id], channel: "editor" });
  share = { id: newId("shr"), organisationId: org.id };
  await db().insert(shares).values({ ...share, pageId, kind: "link", versionId, tokenHash: sha256Hex(newId("shr")), verify: true, createdBy: editor.id });
});

/** The code the delivery lane would send for the newest code row, opened as it opens it. */
async function sentCode(): Promise<string> {
  const [row] = await db().select({ id: shareCodes.id }).from(shareCodes).where(eq(shareCodes.shareId, share.id)).orderBy(sql`${shareCodes.createdAt} desc`).limit(1);
  const [job] = await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, "library.deliver.email.code"), sql`${jobOutbox.payload}->>'codeId' = ${row!.id}`));
  return openFromMail(String((job!.payload as { sealed: string }).sealed));
}

describe("a verification code", () => {
  it("is kept as a keyed digest and queued sealed, so no database read yields it", async () => {
    expect(await requestCode(db(), share, ` ${at("Reader").toUpperCase()} `)).toEqual({ ok: true, email: at("reader") });
    const code = await sentCode();
    expect(code).toMatch(/^\d{6}$/);
    const [row] = await db().select().from(shareCodes).where(eq(shareCodes.shareId, share.id));
    expect(row!.codeHash).not.toBe(sha256Hex(code));
    expect(row!.codeHash).not.toBe(sha256Hex(`${row!.id}:${code}`));
    const [job] = await db().select().from(jobOutbox).where(eq(jobOutbox.kind, "library.deliver.email.code"));
    expect(JSON.stringify(job!.payload)).not.toContain(code);
  });

  it("opens once, for its address only", async () => {
    await requestCode(db(), share, at("reader"));
    const code = await sentCode();
    expect(await checkCode(db(), share, at("other"), code)).toMatchObject({ ok: false, reason: "spent" });
    expect(await checkCode(db(), share, at("reader").toUpperCase(), code.replace(/(\d{3})/, "$1 "))).toEqual({ ok: true, email: at("reader") });
    expect(await checkCode(db(), share, at("reader"), code)).toMatchObject({ ok: false, reason: "spent" });
  });

  it("allows five tries, the right code included, then stops", async () => {
    await requestCode(db(), share, at("reader"));
    const code = await sentCode();
    const wrong = code === "000000" ? "111111" : "000000";
    expect(await checkCode(db(), share, at("reader"), wrong)).toMatchObject({ ok: false, reason: "wrong", message: expect.stringContaining("4 more tries") });
    for (let i = 0; i < 3; i++) await checkCode(db(), share, at("reader"), wrong);
    expect(await checkCode(db(), share, at("reader"), wrong)).toMatchObject({ ok: false, reason: "spent" });
    expect(await checkCode(db(), share, at("reader"), code)).toMatchObject({ ok: false, reason: "spent" });
  });

  it("lasts its minutes", async () => {
    await requestCode(db(), share, at("reader"));
    const code = await sentCode();
    await db().update(shareCodes).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(shareCodes.shareId, share.id));
    expect(await checkCode(db(), share, at("reader"), code)).toMatchObject({ ok: false, reason: "spent" });
  });

  it("is replaced by the next one asked for", async () => {
    await requestCode(db(), share, at("reader"));
    const first = await sentCode();
    await new Promise((r) => setTimeout(r, 5));
    await requestCode(db(), share, at("reader"));
    const second = await sentCode();
    if (first !== second) expect(await checkCode(db(), share, at("reader"), first)).toMatchObject({ ok: false });
    expect(await checkCode(db(), share, at("reader"), second)).toEqual({ ok: true, email: at("reader") });
  });
});

describe("the hourly limits", () => {
  it("one address is sent five codes an hour, through any link", async () => {
    for (let i = 0; i < 5; i++) expect(await requestCode(db(), share, at("bombed"))).toMatchObject({ ok: true });
    expect(await requestCode(db(), share, at("bombed"))).toMatchObject({ ok: false, reason: "rate-limited" });
    // Another address through the same link is still sent one.
    expect(await requestCode(db(), share, at("fine"))).toMatchObject({ ok: true });
  });

  it("one link sends twenty codes an hour, whoever asks", async () => {
    for (let i = 0; i < 20; i++) expect(await requestCode(db(), share, at(`person${i}`))).toMatchObject({ ok: true });
    expect(await requestCode(db(), share, at("one-more"))).toMatchObject({ ok: false, reason: "rate-limited" });
  });

  it("refuses what is not an address", async () => {
    expect(normaliseAddress("not an address")).toBeNull();
    expect(await requestCode(db(), share, "nobody")).toMatchObject({ ok: false, reason: "invalid" });
  });
});
