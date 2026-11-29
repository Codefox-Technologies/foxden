import { createHash } from "node:crypto";
import { orgIdForDomain } from "@codefox/shared/tenancy/domains.ts";
import type { SpaceRight, Visibility } from "@codefox/shared/access";
import { randomId } from "@codefox/shared/ids/index.ts";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { blobs, fileTexts, organisations, pages, spaceMembers, spaces, users, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { indexFileVersion } from "@/lib/search/index";
import type { Viewer } from "@/lib/spaces/access";
import { ensureDefaultSpaceTypes } from "@/lib/spaces/types";
import { seedKind, type SeedKind } from "./space-types";

/** Fresh fixtures for the shell's tests: every organisation, address and slug is new, so nothing collides. */

export interface Org {
  id: string;
  domain: string;
}

export async function seedOrg(db: DbOrTx = getDb()): Promise<Org> {
  const domain = `${randomId(10).toLowerCase().replace(/[^a-z0-9]/g, "x")}.test`;
  const id = orgIdForDomain(domain);
  await db.insert(organisations).values({ id, domain, name: "Test org" });
  // What ensureOrganisation gives a new organisation (0043): its default space types.
  await ensureDefaultSpaceTypes(db, id);
  return { id, domain };
}

export async function seedPerson(
  org: Org,
  opts: { role?: "admin" | "member"; kind?: "person" | "agent"; name?: string; deactivated?: boolean } = {},
  db: DbOrTx = getDb(),
): Promise<Viewer & { email: string; name: string }> {
  const id = newId("usr");
  const name = opts.name ?? `Person ${randomId(4)}`;
  const email = `${id.toLowerCase()}@${opts.kind === "agent" ? "agents." : ""}${org.domain}`;
  const role = opts.role ?? "member";
  await db.insert(users).values({ id, organisationId: org.id, kind: opts.kind ?? "person", email, name, role, deactivatedAt: opts.deactivated ? new Date() : null });
  return { id, organisationId: org.id, role, email, name };
}

export async function seedSpace(
  org: Org,
  opts: { kind?: Exclude<SeedKind, "personal">; visibility?: Visibility; members?: Array<[string, SpaceRight]>; name?: string } = {},
  db: DbOrTx = getDb(),
): Promise<{ id: string; slug: string; name: string }> {
  const id = newId("spc");
  const slug = `s-${randomId(8).toLowerCase().replace(/[^a-z0-9]/g, "x")}`;
  const name = opts.name ?? `Space ${slug}`;
  await db.insert(spaces).values({ id, organisationId: org.id, ...(await seedKind(org.id, opts.kind ?? "team", db)), slug, name, visibility: opts.visibility ?? "private", createdChannel: "editor" });
  for (const [userId, spaceRight] of opts.members ?? []) await db.insert(spaceMembers).values({ organisationId: org.id, spaceId: id, userId, spaceRight });
  return { id, slug, name };
}

/** A doc page with one version, straight into the tables (no access check), for reads and leak tests. */
export async function seedPage(
  org: Org,
  spaceId: string,
  opts: { parentId?: string | null; title?: string; sortKey?: string; authorId: string; markdown?: string },
  db: DbOrTx = getDb(),
): Promise<{ id: string; title: string }> {
  const id = newId("pge");
  const title = opts.title ?? `Page ${randomId(6)}`;
  await db.insert(pages).values({ id, organisationId: org.id, spaceId, parentId: opts.parentId ?? null, sortKey: opts.sortKey ?? "a0", kind: "doc", title });
  await db.insert(versions).values({ id: newId("ver"), organisationId: org.id, pageId: id, number: 1, markdown: opts.markdown ?? "", authorIds: [opts.authorId], channel: "editor" });
  return { id, title };
}

/**
 * A file page with one version the extractor has read (`text`), indexed for search as it would be, straight into the
 * tables (no store, no access check), for reads and leak tests. `renditionOf` marks it a rendition of that doc (0078).
 */
export async function seedFilePage(
  org: Org,
  spaceId: string,
  opts: { title: string; fileName?: string; text: string; authorId: string; parentId?: string | null; sortKey?: string; flagged?: boolean; renditionOf?: string },
  db: DbOrTx = getDb(),
): Promise<string> {
  const id = newId("pge");
  const hash = createHash("sha256").update(`${id}:${opts.text}`).digest("hex");
  await db.insert(pages).values({ id, organisationId: org.id, spaceId, parentId: opts.parentId ?? null, sortKey: opts.sortKey ?? "a0", kind: "file", title: opts.title, renditionOf: opts.renditionOf ?? null });
  await db.transaction(async (tx) => {
    await tx.insert(blobs).values({ hash, size: opts.text.length, contentType: "application/pdf" }).onConflictDoNothing();
    const versionId = newId("ver");
    await tx.insert(versions).values({ id: versionId, organisationId: org.id, pageId: id, number: 1, blobHash: hash, fileName: opts.fileName ?? opts.title, authorIds: [opts.authorId], channel: "import", credentialFlagged: !!opts.flagged });
    await tx.insert(fileTexts).values({ organisationId: org.id, versionId, status: "scanned", text: opts.text });
    await indexFileVersion(tx, { organisationId: org.id, versionId });
  });
  return id;
}
