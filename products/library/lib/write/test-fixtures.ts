/**
 * What the write path's integration tests build on: people, agents, spaces and pages beside
 * `seedDocPage`, and the browser's half of a live session, all in markdown strings so the tests hold
 * whatever codec is behind `lib/doc/codec.ts`.
 */
import { randomId } from "@codefox/shared/ids/index.ts";
import { and, eq, sql } from "drizzle-orm";
import * as Y from "yjs";
import type { SpaceRight } from "@codefox/shared/access";
import { getDb } from "@/lib/db/client";
import { applyMarkdownToYDoc, yDocToMarkdown, YDOC_FRAGMENT } from "@/lib/doc/codec";
import { loadDoc, type LoadedDoc } from "@/lib/doc/log";
import { clashes, docState, jobOutbox, pages, spaceMembers, spaces, users, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { seedKind, type SeedKind } from "@/lib/test/space-types";
import type { ActorKind } from "./access";
import type { ClashRanges } from "./clash";
import { blocksOf } from "./merge";
import { appendEdit } from "./session";
import { writePage, type WriteInput } from "./write";

export async function addUser(organisationId: string, opts: { kind?: ActorKind; role?: "admin" | "member"; ownerUserId?: string } = {}): Promise<string> {
  const id = newId("usr");
  await getDb()
    .insert(users)
    .values({ id, organisationId, kind: opts.kind ?? "person", role: opts.role ?? "member", ownerUserId: opts.ownerUserId, email: `${id.toLowerCase()}@people.test`, name: id });
  return id;
}

export async function addSpace(
  organisationId: string,
  opts: { kind?: SeedKind; visibility?: "org" | "admins" | "private"; ownerId?: string; aiWritesDirectly?: boolean; members?: Array<[string, SpaceRight]> },
): Promise<string> {
  const id = newId("spc");
  const kind = opts.kind ?? "team";
  await getDb()
    .insert(spaces)
    .values({
      id,
      organisationId,
      ...(await seedKind(organisationId, kind)),
      slug: `s-${randomId(10).toLowerCase().replace(/[^a-z0-9]/g, "x")}`,
      name: id,
      visibility: kind === "personal" ? "private" : (opts.visibility ?? "org"),
      ownerId: opts.ownerId ?? null,
      aiWritesDirectly: opts.aiWritesDirectly ?? false,
      createdChannel: "editor",
    });
  for (const [userId, spaceRight] of opts.members ?? []) await getDb().insert(spaceMembers).values({ organisationId, spaceId: id, userId, spaceRight });
  return id;
}

/** A personal space, its owner its one manager. */
export function addPersonalSpace(organisationId: string, ownerId: string): Promise<string> {
  return addSpace(organisationId, { kind: "personal", ownerId, members: [[ownerId, "manage"]] });
}

export async function addPage(organisationId: string, spaceId: string, kind: "doc" | "file" = "doc"): Promise<string> {
  const id = newId("pge");
  await getDb().insert(pages).values({ id, organisationId, spaceId, sortKey: "a0", kind, title: id });
  return id;
}

/** An outside write with the defaults most tests want: an import, against the latest version, with a fresh key. */
export async function write(s: { organisationId: string; pageId: string; userId: string }, markdown: string, over: Partial<WriteInput> = {}) {
  const baseVersion = over.baseVersion !== undefined ? over.baseVersion : await latest(s.pageId);
  return writePage({
    actor: { id: s.userId, kind: "person" },
    organisationId: s.organisationId,
    pageId: s.pageId,
    baseVersion,
    markdown,
    channel: "import",
    idempotencyKey: randomId(),
    ...over,
  });
}

export async function latest(pageId: string): Promise<number | null> {
  const [row] = await getDb().select({ n: sql<number | null>`max(${versions.number})` }).from(versions).where(eq(versions.pageId, pageId));
  return row?.n ?? null;
}

export async function versionRows(pageId: string) {
  return getDb().select().from(versions).where(eq(versions.pageId, pageId)).orderBy(versions.number);
}

export async function stateOf(pageId: string) {
  const [row] = await getDb().select().from(docState).where(eq(docState.pageId, pageId));
  return row;
}

export async function clashRows(pageId: string) {
  return getDb().select().from(clashes).where(eq(clashes.pageId, pageId)).orderBy(clashes.createdAt, clashes.id);
}

export async function events(pageId: string, kind?: string) {
  const rows = await getDb()
    .select()
    .from(jobOutbox)
    .where(and(sql`${jobOutbox.payload}->>'pageId' = ${pageId}`, kind ? eq(jobOutbox.kind, kind) : undefined))
    .orderBy(jobOutbox.createdAt);
  return rows;
}

export function rebuild(loaded: LoadedDoc): Y.Doc {
  const doc = new Y.Doc();
  if (loaded.snapshot) Y.applyUpdate(doc, loaded.snapshot);
  for (const { update } of loaded.updates) Y.applyUpdate(doc, update);
  return doc;
}

/** The live doc's text, as a client that loads the page now would see it. */
export async function liveText(pageId: string): Promise<string> {
  return yDocToMarkdown(rebuild(await loadDoc(getDb(), pageId)));
}

/**
 * A browser in the session: loads the live doc, makes it read `md`, and sends what that took
 * through `appendEdit`, as the collab service does with a client's edits.
 */
export async function type(s: { organisationId: string; pageId: string }, md: string, authorId: string) {
  const loaded = await loadDoc(getDb(), s.pageId);
  return appendEdit(getDb(), { organisationId: s.organisationId, pageId: s.pageId, updates: edits(rebuild(loaded), md), authorId, epoch: loaded.epoch });
}

/** What a doc says, block by block as plain text: how the codec spells it (escapes, a URL's encoding, its tail) aside. */
export function says(md: string): string[] {
  return blocksOf(md).map((b) => b.textContent);
}

/** A clash row's three sides, however the codec ends a passage taken from mid-doc. */
export function sides(ranges: unknown): { base: string; live: string; incoming: string } {
  const r = ranges as ClashRanges;
  return { base: r.base.markdown.trimEnd(), live: r.live.markdown.trimEnd(), incoming: r.incoming.markdown.trimEnd() };
}

/** A browser's edit made on the Yjs doc itself (what markdown cannot say: an empty paragraph), sent through `appendEdit`. */
export async function editLive(s: { organisationId: string; pageId: string }, authorId: string, change: (fragment: Y.XmlFragment) => void) {
  const loaded = await loadDoc(getDb(), s.pageId);
  const doc = rebuild(loaded);
  const updates: Uint8Array[] = [];
  const keep = (u: Uint8Array) => updates.push(u);
  doc.on("update", keep);
  doc.transact(() => change(doc.getXmlFragment(YDOC_FRAGMENT)));
  doc.off("update", keep);
  return appendEdit(getDb(), { organisationId: s.organisationId, pageId: s.pageId, updates, authorId, epoch: loaded.epoch });
}

/** What Enter pressed twice leaves: a paragraph with nothing in it. */
export const emptyParagraph = () => new Y.XmlElement("paragraph");

/** The Yjs updates that make `doc` read `md`. */
export function edits(doc: Y.Doc, md: string): Uint8Array[] {
  const updates: Uint8Array[] = [];
  const keep = (u: Uint8Array) => updates.push(u);
  doc.on("update", keep);
  applyMarkdownToYDoc(doc, md);
  doc.off("update", keep);
  return updates;
}
