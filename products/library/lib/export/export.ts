/**
 * Export (design §5.5, §16.4): a space, or the whole organisation, as a `library-export.v5` archive
 * (`archive.ts`), streamed as it is read so a large space never has to fit in memory.
 *
 * - **Who may:** a space's managers export it (an admin may export any space they can read, since
 *   they may export the organisation that holds it); only an admin exports the organisation, and
 *   that is every space the admin can read, so another person's private space stays theirs (§8.2).
 *   Export takes a space's whole history out at once, past every boundary a share or a room keeps,
 *   so it is the managers' decision, as letting a space share outside is (§8.4).
 * - **One consistent point:** everything is read in one repeatable-read, read-only transaction, so
 *   the archive is the space as it stood at one instant, whatever is written meanwhile.
 * - **Never the app's connections:** that transaction lasts as long as the download does, so it runs
 *   on a connection of its own (`dedicatedDb`), one export per person at a time, and one whose reader
 *   takes nothing for `EXPORT_STALL_MS` fails and rolls back.
 * - **What may not leave does not:** a credential-flagged version, or a file version not scanned
 *   (or not yet), keeps its facts in the archive and leaves its content behind; the manifest lists
 *   it as withheld, with why. A picture or a film has no text to hold a credential, so it is never
 *   held for not being scanned (lib/files/types.ts, owner): an image in a doc, an image
 *   or a video uploaded as a file, and an artifact's images and videos go, like its styles, scripts
 *   and SVG, scanned with it. Anything else Vulpes reads no text from (an artifact's font) stays
 *   behind and is listed withheld. A file an admin released (§16.4, lib/files/release.ts) is no
 *   longer flagged, so it goes like any other. A page whose latest version is withheld leaves its links out too, since a link's
 *   context is a sentence of that version.
 * - **Phase 2's records** (`records.ts`): each table's rows in scope, a line each, after the pages
 *   they name. Shares, invitations and join links go as the hashes the install keeps, so the links
 *   keep working where the archive is imported (`NOTES` says so to whoever holds it); verification
 *   codes, visitors' sessions and frame tokens never go. A row naming a page or version outside the
 *   archive names it no more (the id is cleared), and the importer leaves out a row that cannot be
 *   without it.
 * - **Phase 3's records** (v3, `records.ts`): comments, proposals, watches, AI sessions and their
 *   reverts beside the pages they are on, and in a whole-organisation export each person's notice
 *   settings and the organisation's defaults. A flagged comment, a thread whose quote is flagged and a
 *   proposal holding a credential stay behind as a flagged version does (`withheldTogether`), listed in
 *   the manifest. Never an inbox, a digest or who was told what. Each space carries its managers'
 *   settings and each page its template mark.
 * - **Phase 4's** (v4): each space's "Ask may read this space", and in a whole-organisation export Ask's switch
 *   and each product's links switch; a room's references in its items, as references with their hashes; and a
 *   link into a Fennec, Arctic or Corsac record named in the link map by its id. Never Ask's log.
 * - **Space types** (v5, 0043): the types its spaces are of (a whole organisation's every type), each space's type
 *   key, linked record and look, a logo a manager uploaded among it. Never the logo copied from a linked record.
 * - **Nothing out of scope is named:** a link to a page outside the archive keeps the words written
 *   in the doc and says only that it pointed outside; people are only those its rows name.
 */
import { createReadStream, createWriteStream, type WriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { createGzip } from "node:zlib";
import { and, asc, eq, getTableColumns, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { dedicatedDb, getDb, type Db, type Tx } from "@/lib/db/client";
import { artifactAssets, artifactMeta, blobRefs, blobs, fileTexts, links, mirrorFiles, mirrors, organisations, pages, spaceLogos, spaceMembers, spaces, users, versions } from "@/lib/db/schema";
import { assetType, isTextAsset } from "@/lib/artifacts/parse";
import { blobStore, type BlobStore } from "@/lib/files/store";
import { isPictureOrFilm } from "@/lib/files/types";
import { getSpace, listSpaces, type Viewer } from "@/lib/spaces/access";
import { listSpaceTypes } from "@/lib/spaces/types";
import {
  entry,
  FORMAT,
  NOTES,
  type ArchiveArtifact,
  type ArchiveFormat,
  type ArchiveLink,
  type ArchiveMirror,
  type ArchivePage,
  type ArchivePerson,
  type ArchiveSpace,
  type ArchiveSpaceType,
  type ArchiveVersion,
  type ExportScope,
  type ManifestHeader,
  type WithheldItem,
  type WithheldReason,
} from "./archive";
import { encodeRecord, RECORDS, withheldTogether, type RecordSpec, type Scope } from "./records";
import { TarWriter } from "./tar";

export type ExportRefusal = { ok: false; reason: "not-found" | "forbidden" | "busy"; message: string };
export interface ExportStarted {
  ok: true;
  fileName: string;
  /** The gzipped archive. It fails (errors) rather than end short if anything goes wrong while it is written. */
  stream: Readable;
}

const NOT_FOUND: ExportRefusal = { ok: false, reason: "not-found", message: "That space does not exist, or you cannot open it." };
const MANAGERS_ONLY: ExportRefusal = { ok: false, reason: "forbidden", message: "Only the people managing a space export it. Ask one of them, or a manager." };
const ADMINS_ONLY: ExportRefusal = { ok: false, reason: "forbidden", message: "Only a manager exports the whole organisation." };
const BUSY: ExportRefusal = { ok: false, reason: "busy", message: "You have an export downloading already. Let it finish (or cancel it), then start the next." };

/**
 * How long an export waits on a reader that takes nothing before it fails: a paused or abandoned
 * download does not hold a connection and a snapshot for good. Measured here, not by Postgres'
 * `idle_in_transaction_session_timeout`: postgres.js (3.4.9) throws an uncaught TypeError when the
 * transaction's rollback reaches a connection the server has closed, which would end the app.
 */
export const EXPORT_STALL_MS = 5 * 60_000;

/** The people with an export running in this process. */
const running = new Set<string>();

/** Pages read per query: their versions' text comes with them. */
const BATCH = 25;

/** Checks the exporter's right, then starts the archive streaming. */
export async function startExport(
  input: { viewer: Viewer; scope: ExportScope },
  d: { db?: Db; store?: BlobStore; stallMs?: number } = {},
): Promise<ExportStarted | ExportRefusal> {
  const db = d.db ?? getDb();
  const store = d.store ?? blobStore();
  const { viewer, scope } = input;
  const [exporter] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, viewer.id), eq(users.organisationId, viewer.organisationId), eq(users.kind, "person"), isNull(users.deactivatedAt)));
  if (!exporter) return scope.kind === "space" ? NOT_FOUND : ADMINS_ONLY;
  let label: string;
  if (scope.kind === "space") {
    const space = await getSpace(db, viewer, { id: scope.spaceId });
    if (!space) return NOT_FOUND;
    if (space.right !== "manage" && viewer.role !== "admin") return MANAGERS_ONLY;
    label = space.slug;
  } else {
    if (viewer.role !== "admin") return ADMINS_ONLY;
    label = "organisation";
  }
  // Checked and taken with no await between, so two at once cannot both pass. Held until the
  // download ends, whether read to the end, cancelled or failed.
  if (running.has(viewer.id)) return BUSY;
  running.add(viewer.id);
  const gzip = createGzip();
  gzip.once("close", () => running.delete(viewer.id));
  void (async () => {
    const own = dedicatedDb({ application_name: "library-export" });
    let tmp: string | undefined;
    try {
      const dir = (tmp = await mkdtemp(path.join(os.tmpdir(), "library-export-")));
      await own.db.transaction((tx) => writeArchive({ tx, store, viewer, scope, tar: new TarWriter(gzip, d.stallMs ?? EXPORT_STALL_MS), tmp: dir }), { isolationLevel: "repeatable read", accessMode: "read only" });
    } catch (e) {
      gzip.destroy(e instanceof Error ? e : new Error(String(e)));
    } finally {
      if (tmp) await rm(tmp, { recursive: true, force: true });
      await own.end().catch(() => {});
    }
  })();
  return { ok: true, fileName: `library-${label}-${new Date().toISOString().slice(0, 10)}.tar.gz`, stream: gzip };
}

interface Context {
  tx: Tx;
  store: BlobStore;
  viewer: Viewer;
  scope: ExportScope;
  tar: TarWriter;
  tmp: string;
}

/** A line file in the temp directory, for an entry whose size is known only once it is written. */
class Lines {
  private readonly out: WriteStream;
  count = 0;
  constructor(readonly file: string) {
    this.out = createWriteStream(file);
  }
  async push(value: unknown): Promise<void> {
    this.count++;
    if (!this.out.write(`${JSON.stringify(value)}\n`)) await new Promise<void>((r) => this.out.once("drain", () => r()));
  }
  async close(): Promise<number> {
    await new Promise<void>((resolve, reject) => this.out.end((e?: Error | null) => (e ? reject(e) : resolve())));
    return (await stat(this.file)).size;
  }
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

async function writeArchive(ctx: Context): Promise<void> {
  const { tx, viewer, scope, tar } = ctx;
  const org = viewer.organisationId;
  const manifest = new Lines(path.join(ctx.tmp, "manifest"));
  const counts: ManifestHeader["counts"] = { spaces: 0, pages: 0, versions: 0, blobs: 0, links: 0, records: {} };
  let withheld = 0;
  const put = async (name: string, data: string | Buffer) => manifest.push({ entry: name, ...(await tar.add(name, data)) });
  const json = (value: unknown) => `${JSON.stringify(value, null, 1)}\n`;

  // Read again inside the snapshot: a space whose right changed since the check is not exported.
  const spaceIds =
    scope.kind === "space"
      ? (await getSpace(tx, viewer, { id: scope.spaceId })) ? [scope.spaceId] : []
      : // With the archived spaces (0094): nothing in them is lost, so an archive of everything holds them. A deleted one is not read.
        [...(await listSpaces(tx, viewer)), ...(await listSpaces(tx, viewer, { archived: "only" }))].map((s) => s.id);
  if (scope.kind === "space" && !spaceIds.length) throw new Error("export: the space went before the export began");

  const [organisation] = await tx.select({ id: organisations.id, name: organisations.name, domain: organisations.domain }).from(organisations).where(eq(organisations.id, org));
  const format: ArchiveFormat = { format: FORMAT, exportedAt: new Date().toISOString(), scope, organisation: organisation!, exportedBy: viewer.id, notes: NOTES };
  await put(entry.format, json(format));

  const inSpaces = sql.param(spaceIds);
  const recordScope: Scope = { organisationId: org, spaceIds, wholeOrg: scope.kind === "organisation" };
  // What of phase 3's records stays behind (§16.4), decided before anyone is named, so nobody is named for it.
  const together = await withheldTogether(tx, recordScope);
  recordScope.withheld = together.withheld;
  // Everyone a record in scope names (`RecordSpec.people`).
  const recordPeople = RECORDS.filter((r) => (r.people.length || r.peopleInJson?.length) && r.scope(recordScope)).map((r) => {
    const cols = getTableColumns(r.table) as Record<string, PgColumn>;
    const named = [...r.people.map((p) => sql`${cols[p.col]!}`), ...(r.peopleInJson ?? []).map((p) => sql`(${cols[p.col]!} ->> ${p.key})`)];
    return sql`UNION SELECT unnest(ARRAY[${sql.join(named, sql`, `)}]::text[]) FROM ${r.table} WHERE ${r.scope(recordScope)!}`;
  });
  const named = (await tx.execute(sql`
    WITH RECURSIVE named(id) AS (
      SELECT ${viewer.id}::text
      UNION SELECT unnest(v.author_ids) FROM versions v JOIN pages p ON p.id = v.page_id WHERE p.organisation_id = ${org} AND p.space_id = ANY(${inSpaces}::text[])
      UNION SELECT v.imported_by FROM versions v JOIN pages p ON p.id = v.page_id WHERE p.organisation_id = ${org} AND p.space_id = ANY(${inSpaces}::text[]) AND v.imported_by IS NOT NULL
      UNION SELECT created_by FROM mirrors WHERE organisation_id = ${org} AND space_id = ANY(${inSpaces}::text[])
      UNION SELECT readers_chosen_by FROM mirrors WHERE organisation_id = ${org} AND space_id = ANY(${inSpaces}::text[]) AND readers_chosen_by IS NOT NULL
      UNION SELECT user_id FROM space_members WHERE organisation_id = ${org} AND space_id = ANY(${inSpaces}::text[])
      UNION SELECT owner_id FROM spaces WHERE organisation_id = ${org} AND id = ANY(${inSpaces}::text[]) AND owner_id IS NOT NULL
      UNION SELECT created_by FROM spaces WHERE organisation_id = ${org} AND id = ANY(${inSpaces}::text[]) AND created_by IS NOT NULL
      ${sql.join(recordPeople, sql` `)}
      UNION SELECT u.owner_user_id FROM users u JOIN named n ON n.id = u.id WHERE u.owner_user_id IS NOT NULL
    )
    SELECT id FROM named WHERE id IS NOT NULL`)) as unknown as Array<{ id: string }>;
  const people: ArchivePerson[] = named.length
    ? (
        await tx
          .select()
          .from(users)
          .where(and(eq(users.organisationId, org), inArray(users.id, named.map((n) => n.id))))
          .orderBy(users.id)
      ).map((u) => ({ id: u.id, email: u.email, name: u.name, kind: u.kind, role: u.role, ownerUserId: u.ownerUserId, deactivated: u.deactivatedAt !== null }))
    : [];
  await put(entry.people, json(people));

  const spaceRows = spaceIds.length ? await tx.select().from(spaces).where(and(eq(spaces.organisationId, org), inArray(spaces.id, spaceIds))).orderBy(spaces.id) : [];
  // v5: the space types, before any space names one. A whole organisation's every type; a space's own only.
  const types = (await listSpaceTypes(tx, org)).filter((t) => scope.kind === "organisation" || spaceRows.some((s) => s.typeId === t.id));
  const typeKey = new Map(types.map((t) => [t.id, t.key]));
  const archiveTypes: ArchiveSpaceType[] = types.map(({ id: _id, spaces: _n, ...t }) => ({ ...t, link: t.link ? { app: t.link.app, recordType: t.link.recordType } : null }));
  await put(entry.spaceTypes, json(archiveTypes));
  // A logo a manager uploaded goes with its space; the one copied from its record is the record's, read again wherever it lands.
  const uploads = spaceIds.length
    ? new Map((await tx.select().from(spaceLogos).where(and(eq(spaceLogos.organisationId, org), inArray(spaceLogos.spaceId, spaceIds), eq(spaceLogos.source, "upload")))).map((l) => [l.spaceId, l]))
    : new Map<string, typeof spaceLogos.$inferSelect>();
  const memberRows = spaceIds.length ? await tx.select().from(spaceMembers).where(and(eq(spaceMembers.organisationId, org), inArray(spaceMembers.spaceId, spaceIds))) : [];
  const mirrorRows = spaceIds.length ? await tx.select().from(mirrors).where(and(eq(mirrors.organisationId, org), inArray(mirrors.spaceId, spaceIds))) : [];
  const mirrorFileRows = mirrorRows.length ? await tx.select().from(mirrorFiles).where(inArray(mirrorFiles.spaceId, mirrorRows.map((m) => m.spaceId))).orderBy(mirrorFiles.path) : [];
  // Never the credential or the webhook secret: both are secrets, sealed with this install's own.
  const mirrorOf = (spaceId: string): ArchiveMirror | null => {
    const m = mirrorRows.find((r) => r.spaceId === spaceId);
    return m
      ? {
          repository: m.repository,
          branch: m.branch,
          paths: m.paths,
          hadCredential: m.credential !== null,
          readersChosen: m.readersChosenBy && m.readersChosenAt ? { by: m.readersChosenBy, at: m.readersChosenAt.toISOString() } : null,
          lastCommit: m.lastCommit,
          createdBy: m.createdBy,
          createdAt: m.createdAt.toISOString(),
          files: mirrorFileRows.filter((f) => f.spaceId === spaceId).map((f) => ({ path: f.path, pageId: f.pageId })),
        }
      : null;
  };
  for (const s of spaceRows) {
    const space: ArchiveSpace = {
      id: s.id,
      kind: s.kind,
      type: s.typeId ? typeKey.get(s.typeId)! : null,
      linkedRecordId: s.linkedRecordId,
      look: {
        icon: s.icon,
        emoji: s.emoji,
        hue: s.hue,
        logo: uploads.has(s.id) ? { type: uploads.get(s.id)!.type, base64: Buffer.from(uploads.get(s.id)!.bytes).toString("base64"), sha256: uploads.get(s.id)!.sha256 } : null,
      },
      slug: s.slug,
      name: s.name,
      visibility: s.visibility,
      ownerId: s.ownerId,
      createdBy: s.createdBy,
      createdChannel: s.createdChannel,
      aiWritesDirectly: s.aiWritesDirectly,
      createdAt: s.createdAt.toISOString(),
      members: memberRows.filter((m) => m.spaceId === s.id).map((m) => ({ userId: m.userId, right: m.spaceRight, createdAt: m.createdAt.toISOString() })),
      uploadQuotaMb: s.uploadQuotaMb,
      mirror: mirrorOf(s.id),
      allowOutsideSharing: s.allowOutsideSharing,
      graphColour: s.graphColour,
      commentsFrom: s.commentsFrom,
      suggestionsFrom: s.suggestionsFrom,
      reviewAsks: s.reviewAsks,
      offerOrganisationTemplates: s.offerOrganisationTemplates,
      askReads: s.askReads,
    };
    await put(entry.space(s.id), json(space));
    counts.spaces++;
  }

  // Parents before children, so an importer always has a page's parent.
  const order = (await tx.execute(sql`
    WITH RECURSIVE t AS (
      SELECT id, space_id, 0 AS depth FROM pages WHERE organisation_id = ${org} AND space_id = ANY(${inSpaces}::text[]) AND parent_id IS NULL
      UNION ALL
      SELECT p.id, p.space_id, t.depth + 1 FROM pages p JOIN t ON p.parent_id = t.id
    )
    SELECT id FROM t ORDER BY space_id, depth, id`)) as unknown as Array<{ id: string }>;
  const pageIds = order.map((r) => r.id);
  const inScope = new Set(pageIds);
  const written = new Set<string>();
  const withheldLatest = new Set<string>();
  /** Every version of a page in the archive, withheld or not: what a record may name. */
  const versionsInScope = new Set<string>();

  const withholdImage = async (at: Pick<WithheldItem, "pageId" | "versionId" | "number" | "image">) => {
    await manifest.push({ withheld: { ...at, reason: "not-scanned", detail: "unsupported-type" } });
    withheld++;
  };

  const writeBlob = async (hash: string) => {
    if (written.has(hash)) return;
    const [row] = await tx.select({ size: blobs.size }).from(blobs).where(eq(blobs.hash, hash));
    if (!row) throw new Error(`export: blob ${hash} has no row`);
    const done = await tar.addStream(entry.blob(hash), row.size, (await ctx.store.read(hash)) as AsyncIterable<Uint8Array>);
    if (done.sha256 !== hash) throw new Error(`export: the store's bytes for ${hash} do not hash to it`);
    await manifest.push({ entry: entry.blob(hash), ...done });
    written.add(hash);
    counts.blobs++;
  };

  for (let i = 0; i < pageIds.length; i += BATCH) {
    const batch = pageIds.slice(i, i + BATCH);
    const pageRows = await tx.select().from(pages).where(inArray(pages.id, batch));
    const images = await tx.select({ pageId: blobRefs.pageId, hash: blobRefs.hash, contentType: blobs.contentType }).from(blobRefs).innerJoin(blobs, eq(blobs.hash, blobRefs.hash)).where(inArray(blobRefs.pageId, batch)).orderBy(blobRefs.hash);
    const versionRows = await tx
      .select({ v: versions, scan: fileTexts.status, scanReason: fileTexts.reason })
      .from(versions)
      .leftJoin(fileTexts, eq(fileTexts.versionId, versions.id))
      .where(inArray(versions.pageId, batch))
      .orderBy(versions.pageId, versions.number);
    const versionIds = versionRows.map((r) => r.v.id);
    const refs = versionIds.length
      ? await tx.select({ versionId: blobRefs.versionId, hash: blobRefs.hash, contentType: blobs.contentType }).from(blobRefs).innerJoin(blobs, eq(blobs.hash, blobRefs.hash)).where(inArray(blobRefs.versionId, versionIds)).orderBy(blobRefs.hash)
      : [];
    const assetRows = versionIds.length ? await tx.select().from(artifactAssets).where(inArray(artifactAssets.versionId, versionIds)).orderBy(artifactAssets.versionId, artifactAssets.path) : [];
    const metaRows = versionIds.length ? await tx.select().from(artifactMeta).where(inArray(artifactMeta.versionId, versionIds)) : [];

    for (const id of batch) {
      const p = pageRows.find((r) => r.id === id)!;
      // The page's own images go before its entry, as the archive's order asks; anything that is not a picture stays.
      const pageImages: string[] = [];
      for (const r of images.filter((r) => r.pageId === id)) {
        if (isPictureOrFilm(r.contentType)) {
          await writeBlob(r.hash);
          pageImages.push(r.hash);
        } else await withholdImage({ pageId: id, versionId: null, number: null, image: r.hash });
      }
      const page: ArchivePage = {
        id: p.id,
        spaceId: p.spaceId,
        parentId: p.parentId,
        sortKey: p.sortKey,
        kind: p.kind,
        title: p.title,
        aliases: p.aliases,
        createdAt: p.createdAt.toISOString(),
        trashedAt: iso(p.trashedAt),
        importKey: p.importKey,
        clientMeta: p.clientMeta,
        madeAsFolder: p.madeAsFolder,
        images: pageImages,
        templateScope: p.templateScope,
        key: p.key,
        audience: p.audience,
        confidential: p.confidential,
        renditionOf: p.renditionOf,
      };
      await put(entry.page(id), json(page));
      counts.pages++;

      const mine = versionRows.filter((r) => r.v.pageId === id);
      for (const [k, { v, scan, scanReason }] of mine.entries()) {
        let reason: WithheldReason | null = null;
        if (v.purgedAt === null && v.credentialFlagged) {
          // An artifact is scanned as it is saved (§10), so its flag is a credential even before the extractor reads it.
          reason =
            v.blobHash === null ? "credential-flagged" : scan === "not-scanned" ? "not-scanned" : scan === null && p.kind !== "artifact" ? "not-yet-scanned" : "credential-flagged";
        }
        versionsInScope.add(v.id);
        if (!reason && v.blobHash) await writeBlob(v.blobHash);
        // An artifact's files (§10): what was scanned with it goes with it, what Vulpes cannot read stays.
        let artifact: ArchiveArtifact | null = null;
        const shipped: string[] = [];
        if (p.kind === "artifact" && !reason) {
          const meta = metaRows.find((m) => m.versionId === v.id);
          const held = new Set<string>();
          const assets: ArchiveArtifact["assets"] = [];
          for (const a of assetRows.filter((r) => r.versionId === v.id)) {
            const t = assetType(a.path);
            const readable = (t !== null && isTextAsset(t.category, a.contentType)) || isPictureOrFilm(a.contentType);
            if (readable) {
              await writeBlob(a.blobHash);
              if (!shipped.includes(a.blobHash)) shipped.push(a.blobHash);
            } else if (!held.has(a.blobHash)) {
              held.add(a.blobHash);
              await withholdImage({ pageId: id, versionId: v.id, number: v.number, image: a.blobHash });
            }
            assets.push({ path: a.path, hash: a.blobHash, contentType: a.contentType, size: a.size, ...(readable ? {} : { withheld: true as const }) });
          }
          artifact = {
            assets,
            sections: meta?.sections ?? [],
            readerFields: meta?.readerFields ?? [],
            dropped: meta?.dropped ?? [],
            sandboxFlag: meta?.sandboxFlag ?? null,
            sandboxFlaggedAt: iso(meta?.sandboxFlaggedAt ?? null),
          };
        } else if (!reason) {
          for (const r of refs.filter((r) => r.versionId === v.id && r.hash !== v.blobHash)) {
            if (!isPictureOrFilm(r.contentType)) await withholdImage({ pageId: id, versionId: v.id, number: v.number, image: r.hash });
            else {
              await writeBlob(r.hash);
              if (!shipped.includes(r.hash)) shipped.push(r.hash);
            }
          }
        }
        const version: ArchiveVersion = {
          id: v.id,
          pageId: id,
          number: v.number,
          authorIds: v.authorIds,
          channel: v.channel,
          mcpSessionId: v.mcpSessionId,
          note: v.note,
          name: v.name,
          createdAt: v.createdAt.toISOString(),
          sourceCommit: v.sourceCommit,
          importedAuthor: v.importedAuthor,
          importedBy: v.importedBy,
          content: v.purgedAt ? "purged" : reason ? "withheld" : v.markdown !== null ? "markdown" : "file",
          blobHash: reason ? null : v.blobHash,
          fileName: v.fileName,
          purgedAt: iso(v.purgedAt),
          refs: shipped,
          withheld: reason ? { reason, detail: reason === "not-scanned" ? scanReason : null } : null,
          ...(p.kind === "artifact" ? { artifact } : {}),
        };
        await put(entry.version(id, v.number), json(version));
        counts.versions++;
        if (reason) {
          const item: WithheldItem = { pageId: id, versionId: v.id, number: v.number, reason, detail: version.withheld!.detail };
          await manifest.push({ withheld: item });
          withheld++;
          if (k === mine.length - 1) withheldLatest.add(id);
        } else if (v.markdown !== null) {
          await put(entry.text(id, v.number), v.markdown);
        }
      }
    }
  }

  for (const item of together.items) await manifest.push({ withheld: item });
  withheld += together.items.length;
  for (const spec of RECORDS) {
    const n = await writeRecords(ctx, spec, recordScope, { pages: inScope, versions: versionsInScope, spaces: new Set(spaceIds) }, async (name, size, body) => {
      await manifest.push({ entry: name, ...(await tar.addStream(name, size, body)) });
    });
    if (n) counts.records![spec.name] = n;
  }

  const linkLines = new Lines(path.join(ctx.tmp, "links"));
  for (let i = 0; i < pageIds.length; i += 500) {
    const batch = pageIds.slice(i, i + 500).filter((id) => !withheldLatest.has(id));
    if (!batch.length) continue;
    const rows = await tx.select().from(links).where(and(eq(links.organisationId, org), inArray(links.fromPageId, batch))).orderBy(links.fromPageId, links.ordinal);
    for (const l of rows) {
      const outside = l.toPageId !== null && !inScope.has(l.toPageId);
      const link: ArchiveLink = {
        fromPageId: l.fromPageId,
        ordinal: l.ordinal,
        fromVersion: l.fromVersion,
        target: l.target,
        toPageId: outside ? null : l.toPageId,
        outside,
        targetSpaceId: l.targetSpaceId && spaceIds.includes(l.targetSpaceId) ? l.targetSpaceId : null,
        targetTitle: l.targetTitle,
        targetAnchor: l.targetAnchor,
        targetPath: l.targetPath,
        linkType: l.linkType,
        context: l.context,
        heading: l.heading,
        since: l.since.toISOString(),
        record: l.targetApp && l.targetRecordType && l.targetRecordId ? { app: l.targetApp, type: l.targetRecordType, id: l.targetRecordId } : null,
      };
      await linkLines.push(link);
    }
  }
  counts.links = linkLines.count;
  const linksSize = await linkLines.close();
  await manifest.push({ entry: entry.links, ...(await tar.addStream(entry.links, linksSize, createReadStream(linkLines.file))) });

  const entries = manifest.count - withheld;
  const header: ManifestHeader = { format: FORMAT, entries, withheld, counts };
  const head = Buffer.from(`${JSON.stringify(header)}\n`);
  const bodySize = await manifest.close();
  await tar.addStream(entry.manifest, head.length + bodySize, (async function* () {
    yield head;
    yield* createReadStream(manifest.file) as AsyncIterable<Buffer>;
  })());
  await tar.finish();
}

/** Rows read per query for a record's entry. */
const RECORD_BATCH = 2000;

/**
 * One record's entry (`records.ts`): its rows in scope, a line each, every id of a page, version or
 * space outside the archive cleared so it names nothing out of scope, and the columns its spec drops
 * cleared. Written only when it has a row.
 */
async function writeRecords(
  ctx: Context,
  spec: RecordSpec,
  scope: Scope,
  inArchive: { pages: Set<string>; versions: Set<string>; spaces: Set<string> },
  add: (name: string, size: number, body: AsyncIterable<Uint8Array>) => Promise<void>,
): Promise<number> {
  const where: SQL | null = spec.scope(scope);
  if (!where) return 0;
  const cols = getTableColumns(spec.table) as Record<string, PgColumn>;
  const order = spec.key.map((k) => asc(cols[k]!));
  const lines = new Lines(path.join(ctx.tmp, `records-${spec.name}`));
  const outside = spec.refs.filter((r) => r.kind === "page" || r.kind === "version" || r.kind === "space");
  for (let offset = 0; ; offset += RECORD_BATCH) {
    const rows = (await ctx.tx.select().from(spec.table).where(where).orderBy(...order).limit(RECORD_BATCH).offset(offset)) as Array<Record<string, unknown>>;
    for (const row of rows) {
      const line = encodeRecord(spec, row);
      for (const c of spec.drop ?? []) line[c] = null;
      for (const r of outside) {
        const id = line[r.cols[0]!];
        const set = r.kind === "page" ? inArchive.pages : r.kind === "version" ? inArchive.versions : inArchive.spaces;
        if (typeof id === "string" && !set.has(id)) line[r.cols[0]!] = null;
      }
      await lines.push(line);
    }
    if (rows.length < RECORD_BATCH) break;
  }
  const size = await lines.close();
  if (lines.count) await add(entry.records(spec.name), size, createReadStream(lines.file) as AsyncIterable<Uint8Array>);
  return lines.count;
}
