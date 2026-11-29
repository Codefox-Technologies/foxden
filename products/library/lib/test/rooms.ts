/**
 * Fixtures for rooms' tests (lib/rooms/*.int.test.ts, e2e/rooms/): an organisation with a client space
 * holding a doc, two PDFs (a deck and its locked cut) and an artifact, each saved the way Library saves
 * them, and files marked read by the extractor so the delivery boundary serves them.
 */
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { getDb } from "@/lib/db/client";
import { fileTexts, pages, rooms, versions } from "@/lib/db/schema";
import { blobStore, type BlobStore } from "@/lib/files/store";
import { uploadFilePage, uploadFileVersion } from "@/lib/files/upload";
import { newId } from "@/lib/ids";
import { seedArtifact } from "@/lib/test/artifacts";
import { chunks, makePdf } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { writePage } from "@/lib/write/write";

/** A file page's latest version as the extractor leaves a clean one: scanned, not flagged. */
export async function markScanned(organisationId: string, pageId: string, text = "text", db: Db = getDb()): Promise<string> {
  const [v] = await db.select({ id: versions.id }).from(versions).where(and(eq(versions.organisationId, organisationId), eq(versions.pageId, pageId))).orderBy(desc(versions.number)).limit(1);
  if (!v) throw new Error("no version");
  await db.insert(fileTexts).values({ organisationId, versionId: v.id, status: "scanned", text }).onConflictDoUpdate({ target: fileTexts.versionId, set: { status: "scanned", reason: null, text } });
  await db.update(versions).set({ credentialFlagged: false }).where(eq(versions.id, v.id));
  return v.id;
}

type Person = Awaited<ReturnType<typeof seedPerson>>;

export interface RoomWorld {
  org: Org;
  owner: Person;
  space: { id: string; slug: string; name: string };
  doc: string;
  deck: string;
  deckLocked: string;
  artifact: string;
}

/** A doc page written through the write path, one version per text. */
export async function writeDoc(org: Org, spaceId: string, author: Person, title: string, ...texts: string[]): Promise<string> {
  const pageId = newId("pge");
  await getDb().insert(pages).values({ id: pageId, organisationId: org.id, spaceId, sortKey: "a0", kind: "doc", title });
  for (const [i, markdown] of texts.entries()) {
    const r = await writePage({ actor: { id: author.id, kind: "person" }, organisationId: org.id, pageId, baseVersion: i === 0 ? null : i, markdown, channel: "import", idempotencyKey: newId("job") });
    if (!r.ok) throw new Error(r.message);
  }
  return pageId;
}

/** A PDF file page, read clean. */
export async function pdfPage(owner: Person, spaceId: string, fileName: string, pagesText: string[], store: BlobStore = blobStore()): Promise<string> {
  const up = await uploadFilePage({ actor: { ...owner, kind: "person" }, spaceId, fileName, body: chunks(makePdf(pagesText)) }, { store });
  if (!up.ok) throw new Error(up.message);
  await markScanned(owner.organisationId, up.pageId, pagesText.join("\n"));
  return up.pageId;
}

/** A new version of a PDF file page, read clean. */
export async function pdfVersion(owner: Person, pageId: string, fileName: string, pagesText: string[], store: BlobStore = blobStore()): Promise<void> {
  const up = await uploadFileVersion({ actor: { ...owner, kind: "person" }, organisationId: owner.organisationId, pageId, fileName, body: chunks(makePdf(pagesText)) }, { store });
  if (!up.ok) throw new Error(up.message);
  await markScanned(owner.organisationId, pageId, pagesText.join("\n"));
}

export const HOME_HTML = `<!doctype html><html><body>
<section data-section="hello" id="hello"><h1>Hello <span data-reader-field="first_name">there</span></h1><p>Prepared for <span data-reader-field="company">you</span>.</p></section>
<section data-section="work" id="work"><h2>Our work</h2><p>Twelve weeks, one record.</p></section>
</body></html>`;

/** An organisation with a client space and what a room shows from it. */
export async function seedRoomWorld(opts: { store?: BlobStore; spaceName?: string } = {}): Promise<RoomWorld> {
  const store = opts.store ?? blobStore();
  const org = await seedOrg();
  const owner = await seedPerson(org, { name: "Ada Lovelace" });
  const space = await seedSpace(org, { kind: "client", name: opts.spaceName ?? "Apex Rigging", visibility: "private", members: [[owner.id, "manage"]] });
  const doc = await writeDoc(org, space.id, owner, "Working with us", "# Working with us\n\nHello {first name} at {company}. Twelve weeks, one record.\n\nSee [[Pricing]] and [our site](https://example.test).");
  const deck = await pdfPage(owner, space.id, "deck.pdf", ["The deck, page one", "The deck, page two"], store);
  const deckLocked = await pdfPage(owner, space.id, "deck-locked.pdf", ["The deck, the short cut"], store);
  const artifact = (await seedArtifact(owner, space.id, { title: "Room home", html: HOME_HTML }, { store })).pageId;
  return { org, owner, space, doc, deck, deckLocked, artifact };
}

/**
 * A room as rooms were before publishing was the one way out (0096). A room made now is a draft until it is
 * published (`roomIsOut` in lib/rooms/rooms.ts): no link of it answers and nobody is invited to it. The suites
 * written before that rule make a room and invite people straight away, as every room made before 0096 still works,
 * so they take the mark off (`opens_on_publish` unset is exactly such a room). What a draft refuses has its own
 * tests (lib/rooms/draft-gate.int.test.ts).
 */
export async function asBefore0096(roomId: string, db: Db = getDb()): Promise<string> {
  await db.update(rooms).set({ opensOnPublish: null }).where(eq(rooms.id, roomId));
  return roomId;
}
