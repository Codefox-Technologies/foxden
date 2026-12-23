import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { getDb } from "@/lib/db/client";
import { fileTexts, invitees, pages, rooms, versions } from "@/lib/db/schema";
import { passStepIn, readVisitIn, roomPath } from "@/lib/outsiders/session";
import { tokenHash } from "@/lib/rooms/aliases";
import { blobStore, type BlobStore } from "@/lib/files/store";
import { uploadFilePage, uploadFileVersion } from "@/lib/files/upload";
import { newId } from "@/lib/ids";
import { seedArtifact } from "@/lib/test/artifacts";
import { chunks, makePdf } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { writePage } from "@/lib/write/write";

async function markScanned(organisationId: string, pageId: string, text = "text", db: Db = getDb()): Promise<string> {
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

export async function writeDoc(org: Org, spaceId: string, author: Person, title: string, ...texts: string[]): Promise<string> {
  const pageId = newId("pge");
  await getDb().insert(pages).values({ id: pageId, organisationId: org.id, spaceId, sortKey: "a0", kind: "doc", title });
  for (const [i, markdown] of texts.entries()) {
    const r = await writePage({ actor: { id: author.id, kind: "person" }, organisationId: org.id, pageId, baseVersion: i === 0 ? null : i, markdown, channel: "import", idempotencyKey: newId("job") });
    if (!r.ok) throw new Error(r.message);
  }
  return pageId;
}

export async function pdfPage(owner: Person, spaceId: string, fileName: string, pagesText: string[], store: BlobStore = blobStore()): Promise<string> {
  const up = await uploadFilePage({ actor: { ...owner, kind: "person" }, spaceId, fileName, body: chunks(makePdf(pagesText)) }, { store });
  if (!up.ok) throw new Error(up.message);
  await markScanned(owner.organisationId, up.pageId, pagesText.join("\n"));
  return up.pageId;
}

export async function pdfVersion(owner: Person, pageId: string, fileName: string, pagesText: string[], store: BlobStore = blobStore()): Promise<void> {
  const up = await uploadFileVersion({ actor: { ...owner, kind: "person" }, organisationId: owner.organisationId, pageId, fileName, body: chunks(makePdf(pagesText)) }, { store });
  if (!up.ok) throw new Error(up.message);
  await markScanned(owner.organisationId, pageId, pagesText.join("\n"));
}

const HOME_HTML = `<!doctype html><html><body>
<section data-section="hello" id="hello"><h1>Hello <span data-reader-field="first_name">there</span></h1><p>Prepared for <span data-reader-field="company">you</span>.</p></section>
<section data-section="work" id="work"><h2>Our work</h2><p>Twelve weeks, one record.</p></section>
</body></html>`;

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
 * A room is a draft until published, and no link of a draft answers. This takes the mark off
 * (`opens_on_publish` unset), for suites that make a room and invite people straight away.
 */
export async function asBefore0096(roomId: string, db: Db = getDb()): Promise<string> {
  await db.update(rooms).set({ opensOnPublish: null }).where(eq(rooms.id, roomId));
  return roomId;
}

/** Undefined for a link that names nobody. Long-lived, so a test's clock can move. */
export async function ownBrowser(token: string, db: Db = getDb()): Promise<string | undefined> {
  const [who] = await db.select().from(invitees).where(eq(invitees.tokenHash, tokenHash(token)));
  if (!who) return undefined;
  const scope = { kind: "room" as const, roomId: who.roomId, inviteeId: who.id, organisationId: who.organisationId };
  // One browser per person, as a real one is: kept while it still opens for them here.
  const known = browsers.get(token);
  if (known && (await readVisitIn(db, scope, known, new Date(0)))?.email === who.email) return known;
  const made = (await passStepIn(db, scope, roomPath(token), undefined, { email: who.email }, new Date(0), 100 * 365 * 86_400_000)).value;
  browsers.set(token, made);
  return made;
}
const browsers = new Map<string, string>();
