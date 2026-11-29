import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { spaceMembers, users } from "@/lib/db/schema";
import { volumeStore } from "@/lib/files/store";
import { trashPage, restorePage } from "@/lib/pages/write";
import type { Viewer } from "@/lib/spaces/access";
import { seedArtifact } from "@/lib/test/artifacts";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { audienceMayRead, mediaGrant, mintFrameToken, mintMediaToken, servedFrame, useFrameToken, type FrameGrant } from "./frame-token";
import { artifactVersion } from "./read";

/**
 * Frame and media tokens (design §10, §16.3): a frame token works once and only for a while, on its own
 * origin; a media token works until it expires; and the audience is decided at every use, so a reader
 * who loses the page loses the frame and its media with it.
 */
const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-frames-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

let org: Org;
let owner: Viewer;
let reader: Viewer;
let space: { id: string };
let artifact: { pageId: string; versionId: string };

const MINUTE = 60_000;
const member = (v: Viewer) => ({ kind: "member" as const, userId: v.id });
const mint = (who: Viewer, over: Partial<Parameters<typeof mintFrameToken>[1]> = {}, ttl = MINUTE, now = new Date()) =>
  mintFrameToken(db(), { organisationId: org.id, pageId: artifact.pageId, versionId: artifact.versionId, audience: member(who), base: "app", mode: "scripts", ...over }, ttl, now);

beforeAll(async () => {
  org = await seedOrg();
  owner = await seedPerson(org);
  reader = await seedPerson(org);
  space = await seedSpace(org, { visibility: "private", members: [[owner.id, "manage"], [reader.id, "read"]] });
  const saved = await seedArtifact(owner, space.id, { html: "<!doctype html><h1>Terms</h1>" }, { store });
  const v = await artifactVersion(db(), { organisationId: org.id, pageId: saved.pageId }, saved.version);
  artifact = { pageId: saved.pageId, versionId: v!.id };
});

describe("a frame token", () => {
  it("works once", async () => {
    const { token } = await mint(reader);
    const [a, b] = await Promise.all([useFrameToken(db(), token, "app"), useFrameToken(db(), token, "app")]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(await useFrameToken(db(), token, "app")).toBeNull();
    // Spent, it is what the page reports a misbehaving frame with.
    expect((await servedFrame(db(), token))?.versionId).toBe(artifact.versionId);
  });

  it("only for its time, and only on its own origin", async () => {
    const then = new Date(Date.now() - 2 * MINUTE);
    const old = await mint(reader, {}, MINUTE, then);
    expect(await useFrameToken(db(), old.token, "app")).toBeNull();
    const rooms = await mint(reader);
    expect(await useFrameToken(db(), rooms.token, "rooms")).toBeNull();
    expect(await useFrameToken(db(), rooms.token, "app")).not.toBeNull();
    expect(await useFrameToken(db(), "not-a-token", "app")).toBeNull();
  });

  it("is never a media token, nor a media token a frame token", async () => {
    const { token } = await mint(reader);
    expect(await mediaGrant(db(), token, "app")).toBeNull();
    const grant = (await useFrameToken(db(), token, "app"))!;
    const media = await mintMediaToken(db(), grant, MINUTE);
    expect(await useFrameToken(db(), media, "app")).toBeNull();
    expect(await mediaGrant(db(), media, "app")).not.toBeNull();
    expect(await mediaGrant(db(), media, "app")).not.toBeNull();
    expect(await mediaGrant(db(), media, "rooms")).toBeNull();
  });

  it("an unspent or a draft's frame reports nothing", async () => {
    const { token } = await mint(owner);
    expect(await servedFrame(db(), token)).toBeNull();
    const draft = await mint(owner, { draftHtml: "<p>draft</p>" });
    await useFrameToken(db(), draft.token, "app");
    expect(await servedFrame(db(), draft.token)).toBeNull();
  });
});

describe("its audience, decided at every use", () => {
  const grantFor = async (who: Viewer): Promise<FrameGrant> => (await useFrameToken(db(), (await mint(who)).token, "app"))!;

  it("a member who reads the page may", async () => {
    expect(await audienceMayRead(db(), await grantFor(reader))).toBe(true);
  });

  it("is refused once they lose the page, are switched off, or it goes to the trash", async () => {
    const lost = await seedPerson(org);
    await db().insert(spaceMembers).values({ organisationId: org.id, spaceId: space.id, userId: lost.id, spaceRight: "read" });
    const grant = await grantFor(lost);
    expect(await audienceMayRead(db(), grant)).toBe(true);
    await db().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, space.id), eq(spaceMembers.userId, lost.id)));
    expect(await audienceMayRead(db(), grant)).toBe(false);

    const off = await seedPerson(org);
    await db().insert(spaceMembers).values({ organisationId: org.id, spaceId: space.id, userId: off.id, spaceRight: "read" });
    const offGrant = await grantFor(off);
    await db().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, off.id));
    expect(await audienceMayRead(db(), offGrant)).toBe(false);

    const ownerGrant = await grantFor(owner);
    await trashPage(db(), owner, artifact.pageId);
    expect(await audienceMayRead(db(), ownerGrant)).toBe(false);
    await restorePage(db(), owner, artifact.pageId);
    expect(await audienceMayRead(db(), ownerGrant)).toBe(true);
  });

  it("a version that is not the page's own is refused", async () => {
    const other = await seedArtifact(owner, space.id, { html: "<p>other</p>" }, { store });
    const grant = await grantFor(reader);
    expect(await audienceMayRead(db(), { ...grant, pageId: other.pageId })).toBe(false);
  });

  it("shares and rooms are refused until their own code decides them", async () => {
    for (const kind of ["share", "room"] as const) {
      const { token } = await mint(reader, { audience: { kind, subjectId: "sub_1" } });
      const grant = (await useFrameToken(db(), token, "app"))!;
      expect(grant.audience).toEqual({ kind, subjectId: "sub_1" });
      expect(await audienceMayRead(db(), grant)).toBe(false);
    }
  });

  it("another organisation's member is refused", async () => {
    const stranger = await seedPerson(await seedOrg(), { role: "admin" });
    const grant = await grantFor(reader);
    expect(await audienceMayRead(db(), { ...grant, audience: member(stranger) })).toBe(false);
  });
});
