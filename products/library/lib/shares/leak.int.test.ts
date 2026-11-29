/**
 * §17's share list, against the database: a share reaches its one version and that version's own files,
 * and nothing else; every way a share stops is refused; what may not leave is refused when shared and
 * withdrawn when it becomes so; and the seams a move, the trash and a purge call (lib/write/pins.ts).
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, fileTexts, jobOutbox, notifications, pages, shares, shareViews, spaceMembers, spaces, versions } from "@/lib/db/schema";
import { serveFolderFile } from "@/lib/artifacts/folder";
import { serveMedia } from "@/lib/artifacts/media";
import { reportFrame } from "@/lib/artifacts/frames";
import { serveFrame } from "@/lib/artifacts/serve";
import { saveArtifact } from "@/lib/artifacts/write";
import { volumeStore } from "@/lib/files/store";
import { newId } from "@/lib/ids";
import { uploadDocImage, uploadFilePage } from "@/lib/files/upload";
import { deliverable, deliveredBlob } from "@/lib/outsiders/deliver";
import { deliveredDoc } from "@/lib/outsiders/render";
import { openFromMail } from "@/lib/outsiders/secrets";
import { passStep } from "@/lib/outsiders/session";
import { getPage } from "@/lib/pages/queries";
import { setAllowOutsideSharing } from "@/lib/spaces/write";
import { PNG_BYTES, seedArtifact } from "@/lib/test/artifacts";
import { chunks, makePdf, PNG } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { moveToSpace, planMove } from "@/lib/write/move";
import { purgeDocText } from "@/lib/write/purge";
import { write } from "@/lib/write/test-fixtures";
import { removeExpiredTrash } from "@/lib/write/trash";
import { shareFrame, shareMayRead } from "./frames";
import { memberShare, shareDialog, sharedWithMe } from "./read";
import { checkLinkPassword, visitLink } from "./visit";
import { createShare, revokeShare, type NewShare } from "./write";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-shares-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

type Person = Awaited<ReturnType<typeof seedPerson>>;
let org: Org;
let editor: Person;
let reader: Person;
let colleague: Person;
let spaceId: string;

beforeEach(async () => {
  org = await seedOrg();
  editor = await seedPerson(org, { name: "Ada Editor" });
  reader = await seedPerson(org, { name: "Rita Reader" });
  colleague = await seedPerson(org, { name: "Cole Colleague" });
  spaceId = (await seedSpace(org, { name: "Deals", visibility: "private", members: [[editor.id, "manage"], [reader.id, "read"]] })).id;
  await db().update(spaces).set({ allowOutsideSharing: true }).where(eq(spaces.id, spaceId));
});

/** A doc page in the space, through the write path, with its versions' markdown. */
async function doc(...texts: string[]): Promise<string> {
  const pageId = `pge_${Math.random().toString(36).slice(2, 14)}`;
  await db().insert(pages).values({ id: pageId, organisationId: org.id, spaceId, sortKey: "a0", kind: "doc", title: "Apex proposal" });
  for (const [i, t] of texts.entries()) await write({ organisationId: org.id, pageId, userId: editor.id }, t, { baseVersion: i === 0 ? null : i });
  return pageId;
}

const tokenOf = (link: string | null) => link!.split("/").pop()!;
async function link(pageId: string, over: Partial<Extract<NewShare, { kind: "link" }>> = {}) {
  const made = await createShare(db(), editor, pageId, { kind: "link", version: 1, expiresInDays: null, password: null, verify: false, label: null, ...over });
  if (!made.ok) throw new Error(made.message);
  return { id: made.shareId, token: tokenOf(made.link) };
}

describe("a share link reaches one version and that version's files", () => {
  it("serves only its pinned version and the images it shows: an image only a later version shows is a 404", async () => {
    const pageId = await doc("# Draft");
    const a = await uploadDocImage({ actor: { id: editor.id, kind: "person" }, organisationId: org.id, pageId, body: chunks(PNG) }, { store });
    const b = await uploadDocImage({ actor: { id: editor.id, kind: "person" }, organisationId: org.id, pageId, body: chunks(Buffer.concat([PNG, Buffer.from("later")])) }, { store });
    if (!a.ok || !b.ok) throw new Error("upload failed");
    await write({ organisationId: org.id, pageId, userId: editor.id }, `# Terms\n\n![first](${a.url}) see [[Pricing]] and [site](https://example.test)`, { baseVersion: 1 });
    await write({ organisationId: org.id, pageId, userId: editor.id }, `# Terms v3 SECRET-LATER\n\n![first](${a.url}) ![second](${b.url})`, { baseVersion: 2 });

    const s = await link(pageId, { version: 2 });
    const visit = await visitLink(db(), s.token, undefined);
    if (visit.step !== "open") throw new Error(visit.step);
    expect(visit.delivery.version.number).toBe(2);
    expect(visit.delivery.version.markdown).not.toContain("SECRET-LATER");
    expect(await deliveredBlob(db(), visit.delivery, a.hash)).toMatchObject({ hash: a.hash });
    expect(await deliveredBlob(db(), visit.delivery, b.hash)).toBeNull();
    // What reaches the browser: links are their words, the page link names nothing, and only its own image is drawn.
    const drawn = JSON.stringify(deliveredDoc(visit.delivery.version.markdown!, (h) => (visit.delivery.version.hashes.has(h) ? `/r/_s/${s.token}/i/${h}` : null)));
    expect(drawn).not.toContain('"link"');
    expect(drawn).not.toContain("pageLink");
    expect(drawn).not.toContain("example.test");
    expect(drawn).toContain(`/r/_s/${s.token}/i/${a.hash}`);
    expect(drawn).not.toContain("/api/pages/");
  });

  it("follows the latest version at each view when it is made to", async () => {
    const pageId = await doc("# One");
    const s = await link(pageId, { version: "latest" });
    const first = await visitLink(db(), s.token, undefined);
    expect(first.step === "open" && first.delivery.version.markdown).toContain("# One");
    await write({ organisationId: org.id, pageId, userId: editor.id }, "# Two", { baseVersion: 1 });
    const second = await visitLink(db(), s.token, undefined);
    expect(second.step === "open" && second.delivery.version.markdown).toContain("# Two");
  });

  it("a link reader's report that an interactive page tried to leave its frame tells whoever made the link, once, and flags nothing", async () => {
    const saved = await seedArtifact(editor, spaceId, { html: "<h1>Deck</h1><script>1</script>" }, { store });
    const made = await createShare(db(), editor, saved.pageId, { kind: "link", version: 1, expiresInDays: null, password: null, verify: false, label: null });
    if (!made.ok) throw new Error(made.message);
    const [share] = await db().select().from(shares).where(eq(shares.id, made.shareId));
    const servedFrame = async () => {
      const frame = await shareFrame(db(), share!, "rooms");
      if ("error" in frame) throw new Error(frame.error);
      await serveFrame(db(), store, frame.token, "rooms", new Request(frame.src, { headers: { "sec-fetch-dest": "iframe" } }));
      return frame;
    };
    const first = await servedFrame();
    expect(first.mode).toBe("scripts");
    expect(await reportFrame(db(), first.token, null)).toBe(false);
    expect(await reportFrame(db(), (await servedFrame()).token, null)).toBe(false);
    const rows = await db().select().from(audit).where(and(eq(audit.action, "artifact.frame_reported"), eq(audit.subjectId, saved.pageId)));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: null, detail: { audience: "share", reporter: share!.id, flagged: false } });
    const told = await db().select().from(notifications).where(and(eq(notifications.organisationId, org.id), eq(notifications.kind, "frame.reported")));
    expect(told.map((n) => n.userId)).toEqual([editor.id]);
    // A colleague signed in, reporting the frame the share served them: the same, since the frame is the share's.
    expect(await reportFrame(db(), (await servedFrame()).token, colleague)).toBe(false);
    expect((await servedFrame()).mode).toBe("scripts");
  });

  it("an artifact's frame and media are its pinned version's only, and stop with the share", async () => {
    const BIG = Buffer.concat([PNG_BYTES, Buffer.alloc(300 * 1024, 7)]);
    const LATER = Buffer.concat([PNG_BYTES, Buffer.alloc(300 * 1024, 9)]);
    const saved = await seedArtifact(editor, spaceId, { html: `<h1>Deck</h1><img src="big.png">`, files: [{ path: "big.png", bytes: BIG }] }, { store });
    await saveArtifact({ actor: { id: editor.id, kind: "person" }, viewer: editor, target: { pageId: saved.pageId, baseVersion: 1 }, html: `<h1>Deck v2</h1><img src="big.png"><img src="later.png">`, files: [{ path: "big.png", bytes: BIG }, { path: "later.png", bytes: LATER }], channel: "editor" }, { store });
    const made = await createShare(db(), editor, saved.pageId, { kind: "link", version: 1, expiresInDays: null, password: null, verify: false, label: null });
    if (!made.ok) throw new Error(made.message);
    const [share] = await db().select().from(shares).where(eq(shares.id, made.shareId));
    const frame = await shareFrame(db(), share!, "rooms");
    if ("error" in frame) throw new Error(frame.error);
    const served = await serveFrame(db(), store, frame.token, "rooms", new Request(frame.src, { headers: { "sec-fetch-dest": "iframe" } }), new Date(), true);
    expect(served.status).toBe(200);
    const html = await served.text();
    expect(html).not.toContain("Deck v2");
    // Its own folder, by name (folder.ts): the pinned version's pictures on the rooms' paths, and no later one's.
    const named = (file: string, base: "rooms" | "app" = "rooms") => serveFolderFile(db(), store, frame.token, [file], base, new Request(`http://localhost/r/_f/${frame.token}/${file}`, { headers: { "sec-fetch-dest": "image" } }));
    expect((await named("big.png")).status).toBe(200);
    expect((await named("later.png")).status).toBe(404);
    expect((await named("big.png", "app")).status).toBe(404);
    const media = /\/r\/_m\/([A-Za-z0-9_-]{43})\/([0-9a-f]{64})/.exec(html)!;
    const image = (hash: string) => serveMedia(db(), store, media[1]!, hash, "rooms", new Request(`http://localhost${media[0]}`, { headers: { "sec-fetch-dest": "image" } }));
    expect((await image(media[2]!)).status).toBe(200);
    const later = (await db().execute(sql`SELECT a.blob_hash FROM artifact_assets a JOIN versions v ON v.id = a.version_id WHERE v.page_id = ${saved.pageId} AND v.number = 2 AND a.path = 'later.png'`)) as unknown as Array<{ blob_hash: string }>;
    expect((await image(later[0]!.blob_hash)).status).toBe(404);
    // A colleague's audience is the app's origin; an outsider's frame on the app's paths is refused.
    expect(await shareMayRead(db(), { organisationId: org.id, pageId: saved.pageId, versionId: share!.versionId, draftHtml: null, audience: { kind: "share", subjectId: share!.id }, base: "app", mode: "scripts", expiresAt: new Date() })).toBe(false);
    await revokeShare(db(), editor, share!.id);
    expect((await image(media[2]!)).status).toBe(404);
    expect((await named("big.png")).status).toBe(404);
  });

  it("reaches a colleague as one version, at /shared, without widening who reads the space", async () => {
    const pageId = await doc("# Shared bit", "# Later bit");
    const made = await createShare(db(), editor, pageId, { kind: "member", email: colleague.email, version: 1 });
    expect(made).toMatchObject({ ok: true, link: null });
    expect(await getPage(db(), colleague, pageId)).toBeNull();
    expect((await sharedWithMe(db(), colleague)).map((s) => s.title)).toEqual(["Apex proposal"]);
    const share = await memberShare(db(), colleague, made.ok ? made.shareId : "");
    const d = await deliverable(db(), { organisationId: org.id, pageId }, { versionId: share!.versionId! });
    expect(d.ok && d.version.markdown).toBe("# Shared bit");
    // Nobody else reaches it by its id, and someone who reads the space already is told so.
    expect(await memberShare(db(), reader, share!.id)).toBeNull();
    expect(await createShare(db(), editor, pageId, { kind: "member", email: reader.email, version: 1 })).toMatchObject({ ok: false, message: "Rita Reader can already open this page in its space." });
  });
});

describe("every way a share stops is refused", () => {
  it("expiry", async () => {
    const s = await link(await doc("# A"), { expiresInDays: 1 });
    await db().update(shares).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(shares.id, s.id));
    expect((await visitLink(db(), s.token, undefined)).step).toBe("expired");
  });

  it("a wrong password, and the right one once per visit", async () => {
    const s = await link(await doc("# A"), { password: "correct horse battery" });
    const visit = await visitLink(db(), s.token, undefined);
    expect(visit.step).toBe("password");
    if (visit.step !== "password") return;
    expect(await checkLinkPassword(db(), visit.share, "wrong password here")).toEqual({ ok: false, message: "That password is not right." });
    expect(await checkLinkPassword(db(), visit.share, "correct horse battery")).toEqual({ ok: true });
    const cookie = await passStep(db(), visit.share, s.token, undefined, { passwordOk: true });
    expect(cookie.options).toMatchObject({ path: `/r/_s/${s.token}`, httpOnly: true, sameSite: "strict" });
    expect((await visitLink(db(), s.token, cookie.value)).step).toBe("open");
    // The visit is this link's alone.
    const other = await link(await doc("# B"), { password: "another long password" });
    expect((await visitLink(db(), other.token, cookie.value)).step).toBe("password");
    const [row] = await db().select({ hash: shares.passwordHash }).from(shares).where(eq(shares.id, s.id));
    expect(row!.hash).toMatch(/^\$argon2id\$/);
  });

  it("too many wrong passwords on one link wait an hour", async () => {
    const s = await link(await doc("# A"), { password: "correct horse battery" });
    const [share] = await db().select().from(shares).where(eq(shares.id, s.id));
    const said: string[] = [];
    for (let i = 0; i < 10; i++) {
      const checked = await checkLinkPassword(db(), share!, `wrong ${i} password`);
      expect(checked.ok).toBe(false);
      if (!checked.ok) said.push(checked.message);
    }
    // The last few wrong ones say how many tries are left, and the tenth says the link is resting.
    expect(said[5]).toBe("That password is not right.");
    expect(said[6]).toBe("That password is not right. 3 more tries before this link stops taking passwords for an hour.");
    expect(said[7]).toBe("That password is not right. 2 more tries before this link stops taking passwords for an hour.");
    expect(said[8]).toBe("That password is not right. 1 more try before this link stops taking passwords for an hour.");
    expect(said[9]).toBe("Too many wrong passwords. Try again in an hour.");
    expect(await checkLinkPassword(db(), share!, "correct horse battery")).toEqual({ ok: false, message: "Too many wrong passwords. Try again in an hour." });
  });

  it("a missing verification, for a link that asks and for an address's share", async () => {
    const pageId = await doc("# A");
    const s = await link(pageId, { verify: true });
    expect((await visitLink(db(), s.token, undefined)).step).toBe("verify");
    const [share] = await db().select().from(shares).where(eq(shares.id, s.id));
    const verified = await passStep(db(), share!, s.token, undefined, { email: "someone@apex.test" });
    expect((await visitLink(db(), s.token, verified.value)).step).toBe("open");

    const sent = await createShare(db(), editor, pageId, { kind: "email", email: "Board@Apex.test", version: 1, expiresInDays: 30 });
    if (!sent.ok) throw new Error(sent.message);
    expect(sent.link).toBeNull();
    const [bound] = await db().select().from(shares).where(eq(shares.id, sent.shareId));
    expect(bound).toMatchObject({ email: "board@apex.test", verify: true });
    // Its token was mailed, never shown, and the queued mail holds it sealed, never readable.
    const [job] = await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, "library.deliver.email.share"), sql`${jobOutbox.payload}->>'shareId' = ${sent.shareId}`));
    const token = openFromMail(String((job!.payload as { sealed: string }).sealed));
    expect(JSON.stringify(job!.payload)).not.toContain(token);
    expect((await visitLink(db(), token, undefined)).step).toBe("verify");
    const someoneElse = await passStep(db(), bound!, token, undefined, { email: "someone@apex.test" });
    expect((await visitLink(db(), token, someoneElse.value)).step).toBe("verify");
    const them = await passStep(db(), bound!, token, undefined, { email: "board@apex.test" });
    expect((await visitLink(db(), token, them.value)).step).toBe("open");
  });

  it("revocation, which keeps the view log", async () => {
    const s = await link(await doc("# A"));
    const [share] = await db().select().from(shares).where(eq(shares.id, s.id));
    await db().insert(shareViews).values({ id: newId("shv"), organisationId: org.id, shareId: s.id, version: 1, browser: "Chrome" });
    expect(await revokeShare(db(), reader, s.id)).toMatchObject({ ok: false });
    expect(await revokeShare(db(), editor, s.id)).toEqual({ ok: true });
    expect((await visitLink(db(), s.token, undefined)).step).toBe("withdrawn");
    expect(share).toBeTruthy();
    expect(await db().select().from(shareViews).where(eq(shareViews.shareId, s.id))).toHaveLength(1);
  });
});

describe("what may not leave does not", () => {
  it("a version flagged for a credential is refused when shared", async () => {
    const pageId = await doc("# Keys\n\nghp_Z8m3Qx7Lp2Rk9Vt4Wn6Bj1Ch5Df0Gs3Ea8Yu");
    expect(await createShare(db(), editor, pageId, { kind: "link", version: 1, expiresInDays: null, password: null, verify: false, label: null })).toMatchObject({ ok: false, message: expect.stringContaining("credential") });
  });

  it("a file not scanned, or not yet, is refused when shared, and shared once it is clean", async () => {
    const up = await uploadFilePage({ actor: { ...editor, kind: "person" }, spaceId, fileName: "terms.pdf", body: chunks(makePdf(["Terms"])) }, { store });
    if (!up.ok) throw new Error("upload failed");
    const share = (): Promise<unknown> => createShare(db(), editor, up.pageId, { kind: "link", version: 1, expiresInDays: null, password: null, verify: false, label: null });
    expect(await share()).toMatchObject({ ok: false, message: expect.stringContaining("still checking") });
    const [v] = await db().select({ id: versions.id }).from(versions).where(eq(versions.pageId, up.pageId));
    await db().insert(fileTexts).values({ organisationId: org.id, versionId: v!.id, status: "not-scanned", reason: "no-text-layer" });
    expect(await share()).toMatchObject({ ok: false, message: expect.stringContaining("could not read") });
    await db().update(fileTexts).set({ status: "scanned", reason: null, text: "Terms" }).where(eq(fileTexts.versionId, v!.id));
    await db().update(versions).set({ credentialFlagged: false }).where(eq(versions.id, v!.id));
    expect(await share()).toMatchObject({ ok: true });
  });

  it("a version that becomes flagged after it was shared is withdrawn from then on", async () => {
    const pageId = await doc("# Clean");
    const s = await link(pageId);
    expect((await visitLink(db(), s.token, undefined)).step).toBe("open");
    await db().update(versions).set({ credentialFlagged: true }).where(and(eq(versions.pageId, pageId), eq(versions.number, 1)));
    const after = await visitLink(db(), s.token, undefined);
    expect(after.step === "refused" && after.refusal).toMatchObject({ reason: "withdrawn", why: "flagged" });
  });

  it("a purge withdraws the item at once and keeps the view log", async () => {
    const pageId = await doc("# Plan\n\nAcme acquisition codename Bluebird");
    const s = await link(pageId);
    const follow = await link(pageId, { version: "latest" });
    await db().insert(shareViews).values({ id: newId("shv"), organisationId: org.id, shareId: s.id, version: 1, browser: "Safari" });
    const admin = await seedPerson(org, { role: "admin" });
    expect(await purgeDocText({ actorId: admin.id, organisationId: org.id, pageId, text: "codename Bluebird", versions: [1], reason: "legal request" })).toMatchObject({ ok: true });
    for (const t of [s.token, follow.token]) expect((await visitLink(db(), t, undefined)).step).toBe("withdrawn");
    expect(await db().select().from(shareViews).where(eq(shareViews.shareId, s.id))).toHaveLength(1);
  });
});

describe("the seams a move, the trash and a purge call", () => {
  it("a move lists the shares on a page, then revokes them", async () => {
    const pageId = await doc("# Moving");
    const s = await link(pageId, { label: "Apex board" });
    await createShare(db(), editor, pageId, { kind: "member", email: colleague.email, version: 1 });
    const other = (await seedSpace(org, { name: "Elsewhere", members: [[editor.id, "manage"]] })).id;
    const mover = { ...editor, kind: "person" as const };
    const plan = await planMove(mover, pageId);
    expect(plan!.shares.map((x) => x.label).sort()).toEqual(["Anyone with the link (Apex board)", "Cole Colleague"]);
    expect(await moveToSpace({ person: mover, pageId, spaceId: other, withHistory: false, waitMs: 0 })).toMatchObject({ ok: true });
    expect((await visitLink(db(), s.token, undefined)).step).toBe("gone");
    expect((await db().select({ why: shares.revokedWhy }).from(shares).where(eq(shares.pageId, pageId))).map((r) => r.why)).toEqual(["moved", "moved"]);
    expect(await sharedWithMe(db(), colleague)).toEqual([]);
  });

  it("the trash keeps a page a live share pins, and lets it go once the share stops", async () => {
    const pageId = await doc("# Old");
    const s = await link(pageId);
    await db().update(pages).set({ trashedAt: new Date(Date.now() - 40 * 86_400_000) }).where(eq(pages.id, pageId));
    // In the trash it is not delivered (it reads withdrawn) but it is kept.
    expect((await visitLink(db(), s.token, undefined)).step).toBe("refused");
    expect((await removeExpiredTrash(db())).removed).not.toContain(pageId);
    await revokeShare(db(), editor, s.id);
    expect((await removeExpiredTrash(db())).removed).toContain(pageId);
  });
});

describe("who may share", () => {
  it("outside the organisation only where the space allows it, and the switch is a manager's", async () => {
    const pageId = await doc("# A");
    await db().update(spaces).set({ allowOutsideSharing: false }).where(eq(spaces.id, spaceId));
    for (const input of [
      { kind: "link", version: 1, expiresInDays: null, password: null, verify: false, label: null },
      { kind: "email", email: "x@apex.test", version: 1, expiresInDays: null },
    ] as NewShare[]) {
      expect(await createShare(db(), editor, pageId, input)).toMatchObject({ ok: false, message: expect.stringContaining("does not allow sharing outside") });
    }
    expect(await createShare(db(), editor, pageId, { kind: "member", email: colleague.email, version: 1 })).toMatchObject({ ok: true });
    await db().insert(spaceMembers).values({ organisationId: org.id, spaceId, userId: colleague.id, spaceRight: "edit" });
    await expect(setAllowOutsideSharing(db(), colleague, spaceId, true)).rejects.toThrow("Only the people managing this space");
    await setAllowOutsideSharing(db(), editor, spaceId, true);
    expect(await createShare(db(), editor, pageId, { kind: "email", email: "x@apex.test", version: 1, expiresInDays: null })).toMatchObject({ ok: true });
    // An address of the organisation's own is a colleague, not an outsider.
    expect(await createShare(db(), editor, pageId, { kind: "email", email: reader.email, version: 1, expiresInDays: null })).toMatchObject({ ok: false, message: expect.stringContaining("as a colleague") });
  });

  it("a reader who is not an editor cannot share, nor see the page's shares", async () => {
    const pageId = await doc("# A");
    expect(await createShare(db(), reader, pageId, { kind: "member", email: colleague.email, version: 1 })).toEqual({ ok: false, message: "Only someone who can edit this page shares it." });
    expect(await shareDialog(db(), reader, pageId)).toEqual({ error: "Only someone who can edit this page shares it." });
    // Someone who cannot read the page is told it does not exist.
    expect(await createShare(db(), colleague, pageId, { kind: "member", email: reader.email, version: 1 })).toEqual({ ok: false, message: "That page does not exist, or you cannot open it." });
  });
});
