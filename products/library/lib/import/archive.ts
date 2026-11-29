/**
 * Importing a `library-export.v4` archive (design §5.5), or a v1, v2 or v3 one, into this install, keeping
 * what it was: the ids of spaces, pages and versions, every space's settings and every page's template
 * mark, every version's number, authors, channel, time, name and note, every file's bytes, an
 * artifact's asset map, and the records (`records.ts`): phase 2's (render provenance, the brand, shares
 * and their views, and every room's history, its links' hashes included, so the links keep working
 * here) and phase 3's (comments, proposals, watches, AI sessions and their reverts, each person's notice
 * settings and the organisation's defaults) and phase 4's (Ask's and the suite links' switches, each space's
 * "Ask may read this space", and a room's references with their hashes, which open here only where the same
 * Fennec or Corsac is paired again). The round-trip test (`archive.int.test.ts`) is what holds it to that.
 *
 * - **Only an admin imports**, into their own organisation. Every space it writes is one they made
 *   in the import or one they can already edit; a personal space is imported only by its owner, into
 *   their own personal space. The importer manages each space it makes, beside the archive's own
 *   managers, unless the archive already gives them the edit right there.
 * - **Checked before anything is written.** A first pass reads the whole archive and holds every
 *   entry to the manifest's SHA-256 and size, and refuses anything it does not know; only then does
 *   a second pass write, checking each entry again as it goes.
 * - **Through the write path.** Each version is made by `insertVersion`, so it is indexed, linked,
 *   scanned for credentials (a file is flagged until the extractor has read it again) and queued
 *   for extraction like any other; a file's bytes go through the store, verified against their hash.
 * - **People** are matched by address in this organisation. Anyone not here is added as a member
 *   (never an admin: the report names who was one), with the archive's id where it is free.
 * - **Idempotent.** A page or space already here is left as it is, so a run that stopped part way
 *   is finished by running it again. Each page arrives whole (its row and all its versions in one
 *   transaction) or not at all.
 * - **It tells nobody anything.** A version made here emits the write path's events, which the notice
 *   lane consumes (watchers told, its authors set watching, whoever it mentions told). An imported
 *   version is history, not news, so each page's events are marked done in its own transaction, as 0033
 *   marked the backlog: no notice, no mail and no watch comes of an import beyond the watches it carries.
 *   That, not a copy of who was told (`text_mentions`, never exported), is what keeps a restored install
 *   from telling everyone again.
 * - **One name per version of a page** (0034): an archive made before it may hold two versions of a
 *   page under one name, ignoring case. They are named as 0034 named them: the newest keeps it, and
 *   each older one, newest first, takes the next free " (2)", " (3)"...; the report lists each.
 * - **Withheld versions** (§16.4) were never in the archive: the report lists each, as the manifest
 *   does, and the page's numbers keep the gap. A record naming one keeps the row without it where the
 *   row may be without it (a share's pin), and is left out where it may not.
 * - **Records** keep their ids and are written in the archive's order, a row's parents first, people
 *   mapped as for versions. A row whose parent is not here (its page skipped, its version withheld, its
 *   id or its link's hash already another organisation's on this install) is left out, and the report
 *   lists it with why; a row already here is left as it is. A person's own row (a watch, their notice
 *   settings) is never given to someone else: one whose address is another organisation's here is left out.
 */
import { createHash, randomBytes } from "node:crypto";
import { findCredentials, type CredentialHit } from "@codefox/shared/files/credentials.ts";
import { createReadStream } from "node:fs";
import { createGunzip } from "node:zlib";
import { hasHumanManager, memberStatus, spaceRightFor, spaceRightIncludes, type SpaceRight } from "@codefox/shared/access";
import { and, eq, getTableColumns, inArray, or, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { getDb, type Db } from "@/lib/db/client";
import { withPageLock } from "@/lib/doc/log";
import { artifactAssets, artifactMeta, jobOutbox, links, mirrorFiles, mirrors, pages, spaceLogos, spaceMembers, spaces, spaceTypes, users, versions, type LegacySpaceKind, type SpaceKind } from "@/lib/db/schema";
import { CONSUMED_EVENTS } from "@/lib/outbox/jobs";
import { keptType, scansAsText, scanText } from "@/lib/artifacts/parse";
import { EXTRACT_MAX_BYTES } from "@/lib/files/extract";
import { readBytes, readText } from "@/lib/artifacts/read";
import { mirrorBox } from "@/lib/mirror/config";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { maxFileBytes } from "@/lib/files/upload";
import { holdBlob, referenceFromPage, referenceFromVersion, storeBlob } from "@/lib/files/blobs";
import { blobStore, type BlobStore } from "@/lib/files/store";
import { newId } from "@/lib/ids";
import { canEditPages, getSpace, type Viewer } from "@/lib/spaces/access";
import { adminImporter } from "./operator";
import { uniqueSlug } from "@/lib/spaces/slug";
import { isSpaceIconName } from "@/lib/spaces/icon-names";
import { parseEmoji } from "@/lib/spaces/look";
import { linkedRecordChanged } from "@/lib/spaces/logo";
import { COLLECTION_COLUMNS, defaultForLegacyKind, isAgentReach, isLegacyKind, makeDefaultType, SPACE_LINK_TARGETS, spaceTypeBy, type SpaceType } from "@/lib/spaces/types";
import { readLogo } from "@/lib/render/brand";
import { isPersonHue } from "@/packages/brand/react/person-hues";
import { insertVersion } from "@/lib/write/versions";
import { keyHolder, PAGE_KEY } from "@/lib/pages/keys";
import { classificationOf, isAudience } from "@/lib/pages/classification";
import { lockSpace } from "@/lib/pages/write";
import {
  ENTRY,
  entry,
  FORMATS,
  type ArchiveFormat,
  type ArchiveLink,
  type ArchiveMirror,
  type ArchivePage,
  type ArchivePerson,
  type ArchiveSpace,
  type ArchiveSpaceType,
  type ArchiveVersion,
  type ManifestHeader,
  type ManifestLine,
  type WithheldItem,
} from "@/lib/export/archive";
import { decodeRecord, keyOf, RECORD_NAMES, RECORDS, type RecordSpec, type RefKind } from "@/lib/export/records";
import { readTar, type TarEntry } from "@/lib/export/tar";

export type ImportRefusal = { ok: false; reason: "forbidden" | "invalid"; message: string };

export interface ArchiveImportReport {
  ok: true;
  format: ArchiveFormat;
  people: { matched: number; created: number; wereAdmins: string[]; elsewhere: string[] };
  spaces: Array<{ id: string; name: string; outcome: "created" | "existing" | "personal" | "skipped"; slug?: string; note?: string }>;
  /** Each space type the archive's spaces are of (v5's `space-types.json`, or a legacy kind's), and whether it was here already or made now. */
  spaceTypes: Array<{ key: string; outcome: "matched" | "created"; note?: string }>;
  pages: { imported: number; existing: number; skipped: number };
  versions: { imported: number; purged: number };
  blobs: number;
  /** Every version, image, comment, thread or proposal the exporter's Library kept back, as its manifest lists them. */
  withheld: WithheldItem[];
  /** Each version whose name another of its page's versions already had, ignoring case, and its name here (0034). */
  renamed: Array<{ pageId: string; version: number; from: string; to: string }>;
  /** Each live page whose key (0047) a live page in its space here has already: it is imported without it. */
  keysLeftOff: Array<{ pageId: string; key: string }>;
  links: { reconciled: number; missing: number };
  /** The records, per entry (`records.ts`): written now, here already, left out. */
  records: Record<string, { imported: number; existing: number; leftOut: number }>;
  /** Each record left out, by its entry and key, with why. */
  leftOut: Array<{ record: string; key: string; why: string }>;
  problems: string[];
}

export interface Deps {
  db?: Db;
  store?: BlobStore;
}

const ADMINS_ONLY: ImportRefusal = { ok: false, reason: "forbidden", message: "Only a manager imports an archive." };

class Invalid extends Error {}

/** The entries of a gzipped archive on disk. */
function entries(file: string): AsyncGenerator<TarEntry> {
  const gunzip = createGunzip();
  createReadStream(file)
    .on("error", (e) => gunzip.destroy(e))
    .pipe(gunzip);
  return readTar(gunzip);
}

const known = (name: string) => {
  if (name === entry.format || name === entry.people || name === entry.spaceTypes || name === entry.links || name === entry.manifest) return true;
  const record = ENTRY.records.exec(name);
  if (record) return RECORD_NAMES.includes(record[1]!);
  return Object.values(ENTRY).some((re) => re.test(name));
};
const isFormat = (f: unknown): f is ArchiveFormat["format"] => (FORMATS as readonly unknown[]).includes(f);

async function readAll(body: AsyncIterable<Buffer>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of body) chunks.push(c);
  return Buffer.concat(chunks);
}

async function* lines(body: AsyncIterable<Buffer>): AsyncGenerator<string> {
  let rest = "";
  for await (const chunk of body) {
    const parts = (rest + chunk.toString("utf8")).split("\n");
    rest = parts.pop()!;
    for (const line of parts) if (line) yield line;
  }
  if (rest) yield rest;
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

interface Verified {
  format: ArchiveFormat;
  sums: Map<string, string>;
  withheld: WithheldItem[];
}

/** Pass one: every entry known, each matching the manifest, the manifest last and whole. */
async function verify(file: string): Promise<Verified> {
  const seen = new Map<string, { sha256: string; bytes: number }>();
  let format: ArchiveFormat | null = null;
  let header: ManifestHeader | null = null;
  const listed = new Map<string, { sha256: string; bytes: number }>();
  const withheld: WithheldItem[] = [];
  for await (const e of entries(file)) {
    if (header) throw new Invalid("The archive goes on after its manifest.");
    if (!known(e.name)) throw new Invalid(`The archive holds ${e.name}, which this version of Vulpes cannot import.`);
    if (seen.has(e.name)) throw new Invalid(`The archive holds ${e.name} twice.`);
    if (e.name === entry.manifest) {
      for await (const line of lines(e.body)) {
        if (!header) {
          header = JSON.parse(line) as ManifestHeader;
          if (!isFormat(header.format)) throw new Invalid(`The archive is ${String(header.format)}, which this version of Vulpes does not read (it reads ${FORMATS.join(" and ")}).`);
          continue;
        }
        const item = JSON.parse(line) as ManifestLine;
        if ("withheld" in item) withheld.push(item.withheld);
        else listed.set(item.entry, { sha256: item.sha256, bytes: item.bytes });
      }
      if (!header) throw new Invalid("The archive's manifest is empty.");
      continue;
    }
    const hash = createHash("sha256");
    let bytes = 0;
    const kept: Buffer[] = [];
    for await (const chunk of e.body) {
      hash.update(chunk);
      bytes += chunk.length;
      if (e.name === entry.format) kept.push(chunk);
    }
    const digest = hash.digest("hex");
    const blob = ENTRY.blob.exec(e.name);
    if (blob && blob[1] !== digest) throw new Invalid(`${e.name} does not hash to its name.`);
    seen.set(e.name, { sha256: digest, bytes });
    if (e.name === entry.format) format = JSON.parse(Buffer.concat(kept).toString("utf8")) as ArchiveFormat;
  }
  if (!header) throw new Invalid("The archive has no manifest: it is not whole.");
  if (!format || !isFormat(format.format) || format.format !== header.format) throw new Invalid(`The archive is not ${FORMATS.join(" or ")}.`);
  // A record is carried from the format that brought it (v2 phase 2's, v3 phase 3's): an older archive holding a newer one is not whole.
  for (const n of seen.keys()) {
    const spec = RECORDS.find((r) => r.name === ENTRY.records.exec(n)?.[1]);
    if (spec && FORMATS.indexOf(format.format) < FORMATS.indexOf(spec.since ?? "library-export.v2")) throw new Invalid(`A ${format.format} archive holds no ${spec.name} records.`);
  }
  if (seen.has(entry.spaceTypes) && FORMATS.indexOf(format.format) < FORMATS.indexOf("library-export.v5")) throw new Invalid(`A ${format.format} archive holds no space types.`);
  if (listed.size !== seen.size || header.entries !== seen.size || header.withheld !== withheld.length) throw new Invalid("The archive's entries do not match its manifest.");
  for (const [name, got] of seen) {
    const want = listed.get(name);
    if (!want || want.sha256 !== got.sha256 || want.bytes !== got.bytes) throw new Invalid(`${name} does not match the manifest: the archive is damaged.`);
  }
  return { format, sums: new Map([...seen].map(([k, v]) => [k, v.sha256])), withheld };
}

interface Pending {
  page: ArchivePage;
  versions: Array<ArchiveVersion & { markdown?: string }>;
}

interface Run {
  db: Db;
  store: BlobStore;
  importer: Viewer & { email: string };
  report: ArchiveImportReport;
  /** The archive's people, to who they are here. */
  people: Map<string, string>;
  /** The archive's people whose address is someone's in another organisation here: their authorship is the importer's, their own rows nobody's. */
  elsewhere: Set<string>;
  /** The archive's spaces, to the space here (null: skipped). */
  spaces: Map<string, string | null>;
  /** The archive's space types by key (v5), and legacy kinds as `legacy:<kind>` (v1 to v4), to the type here. */
  types: Map<string, SpaceType>;
  /** Pages of the archive that are here, imported now or before. */
  here: Set<string>;
  blobSizes: Map<string, number>;
  /** Mirrored spaces this run made, and their mirrors, set up again once their pages are here. */
  mirrors: Array<{ spaceId: string; mirror: ArchiveMirror }>;
  /** Each page this run made that the archive marks a rendition of a doc (0078), marked once every page is here. */
  renditions: Array<{ file: string; doc: string }>;
  /** Each kind of record a later one may name, by its key: the ones here, written now or before. */
  have: Map<RefKind, Set<string>>;
}

export async function importArchive(input: { importer: Viewer; file: string }, d: Deps = {}): Promise<ArchiveImportReport | ImportRefusal> {
  const db = d.db ?? getDb();
  const store = d.store ?? blobStore();
  const me = await adminImporter(db, input.importer);
  if (!me) return ADMINS_ONLY;

  let verified: Verified;
  try {
    verified = await verify(input.file);
  } catch (e) {
    if (e instanceof Invalid || (e instanceof Error && e.message.startsWith("tar:"))) return { ok: false, reason: "invalid", message: e.message };
    if (e instanceof SyntaxError) return { ok: false, reason: "invalid", message: "The archive holds JSON that does not parse." };
    throw e;
  }

  const run: Run = {
    db,
    store,
    importer: me,
    report: {
      ok: true,
      format: verified.format,
      people: { matched: 0, created: 0, wereAdmins: [], elsewhere: [] },
      spaces: [],
      spaceTypes: [],
      pages: { imported: 0, existing: 0, skipped: 0 },
      versions: { imported: 0, purged: 0 },
      blobs: 0,
      withheld: verified.withheld,
      renamed: [],
      keysLeftOff: [],
      links: { reconciled: 0, missing: 0 },
      records: {},
      leftOut: [],
      problems: [],
    },
    people: new Map(),
    elsewhere: new Set(),
    spaces: new Map(),
    types: new Map(),
    here: new Set(),
    blobSizes: new Map(),
    mirrors: [],
    renditions: [],
    have: new Map(),
  };

  let pending: Pending | null = null;
  const flush = async () => {
    if (pending) await importPage(run, pending);
    pending = null;
  };
  for await (const e of entries(input.file)) {
    const want = verified.sums.get(e.name);
    if (e.name === entry.manifest) continue;
    let m: RegExpExecArray | null;
    if ((m = ENTRY.blob.exec(e.name))) {
      const stored = await storeBlob(db, store, e.body, { maxBytes: maxFileBytes(), expectHash: m[1] });
      run.blobSizes.set(stored.hash, stored.size);
      run.report.blobs++;
      continue;
    }
    if (e.name === entry.links) {
      await flush();
      await reconcileLinks(run, e.body);
      continue;
    }
    if ((m = ENTRY.records.exec(e.name))) {
      await flush();
      const spec = RECORDS.find((r) => r.name === m![1])!;
      const hash = createHash("sha256");
      await importRecords(run, spec, (async function* () {
        for await (const c of e.body) {
          hash.update(c);
          yield c;
        }
      })());
      if (hash.digest("hex") !== want) throw new Error(`import: ${e.name} changed since it was checked`);
      continue;
    }
    const bytes = await readAll(e.body);
    if (sha256(bytes) !== want) throw new Error(`import: ${e.name} changed since it was checked`);
    const text = bytes.toString("utf8");
    if (e.name === entry.format) continue;
    if (e.name === entry.people) await importPeople(run, JSON.parse(text) as ArchivePerson[]);
    else if (e.name === entry.spaceTypes) await importSpaceTypes(run, JSON.parse(text) as ArchiveSpaceType[]);
    else if (ENTRY.space.test(e.name)) await importSpace(run, JSON.parse(text) as ArchiveSpace);
    else if (ENTRY.page.test(e.name)) {
      await flush();
      pending = { page: JSON.parse(text) as ArchivePage, versions: [] };
    } else if (ENTRY.version.test(e.name)) {
      (pending as Pending | null)?.versions.push(JSON.parse(text) as ArchiveVersion);
    } else if ((m = ENTRY.text.exec(e.name))) {
      const v = (pending as Pending | null)?.versions.find((x) => x.number === Number(m![2]));
      if (v) v.markdown = text;
    }
  }
  await flush();
  await markRenditions(run);
  for (const m of run.mirrors) await importMirror(run, m.spaceId, m.mirror);
  return run.report;
}

/**
 * The archive's rendition marks (0078), on the file pages this run made, once their docs may be here too (a page and
 * its doc come in either order): each where the doc came in, is a doc, and sits in the file's space here, as a mark
 * is checked where it is made. A page that was here already keeps its own mark, as it keeps everything else.
 */
async function markRenditions(run: Run): Promise<void> {
  const pairs = run.renditions.filter((r) => run.here.has(r.doc));
  if (!pairs.length) return;
  const org = run.importer.organisationId;
  await run.db.execute(sql`
    UPDATE pages f SET rendition_of = x.doc
      FROM unnest(${sql.param(pairs.map((p) => p.file))}::text[], ${sql.param(pairs.map((p) => p.doc))}::text[]) AS x(file, doc)
      JOIN pages d ON d.id = x.doc
     WHERE f.id = x.file AND f.organisation_id = ${org} AND d.organisation_id = ${org}
       AND f.kind = 'file' AND f.rendition_of IS NULL AND d.kind = 'doc' AND d.space_id = f.space_id`);
}

/**
 * A mirrored space's mirror, set up again (§5.7): what it follows, where it got to and which page
 * each file is, so its next run carries on from there. Never a credential (the archive has none: an
 * admin sets it again, until when a private repository is not read and the mirror says why) and a
 * webhook secret of this install's own, to paste into GitHub. A file whose page did not come in makes
 * the next run read the whole history again.
 */
async function importMirror(run: Run, spaceId: string, m: ArchiveMirror): Promise<void> {
  const org = run.importer.organisationId;
  const files = m.files.filter((f) => run.here.has(f.pageId));
  const chooser = m.readersChosen ? (who(run, m.readersChosen.by) ?? run.importer.id) : null;
  await run.db.transaction(async (tx) => {
    const made = await tx
      .insert(mirrors)
      .values({
        spaceId,
        organisationId: org,
        repository: m.repository,
        branch: m.branch,
        paths: m.paths,
        credential: null,
        webhookSecret: mirrorBox.encryptSecret(randomBytes(32).toString("base64url")),
        readersChosenBy: chooser,
        readersChosenAt: m.readersChosen ? new Date(m.readersChosen.at) : null,
        lastCommit: files.length === m.files.length ? m.lastCommit : null,
        createdBy: who(run, m.createdBy) ?? run.importer.id,
        createdAt: new Date(m.createdAt),
      })
      .onConflictDoNothing()
      .returning({ spaceId: mirrors.spaceId });
    if (made.length && files.length) await tx.insert(mirrorFiles).values(files.map((f) => ({ organisationId: org, spaceId, path: f.path, pageId: f.pageId })));
  });
  const entry = run.report.spaces.find((s) => s.id === spaceId);
  const note = m.hadCredential
    ? "Its mirror is set up again without its credential: set it in the space's settings, and give GitHub the new webhook secret shown there."
    : "Its mirror is set up again: give GitHub the new webhook secret shown in the space's settings.";
  if (entry) entry.note = entry.note ? `${entry.note} ${note}` : note;
}

/** People: by address in this organisation, else added as members. */
async function importPeople(run: Run, people: ArchivePerson[]): Promise<void> {
  const org = run.importer.organisationId;
  const owners: Array<[string, string]> = [];
  for (const p of people) {
    const [found] = await run.db.select({ id: users.id, organisationId: users.organisationId }).from(users).where(eq(users.email, p.email.toLowerCase()));
    if (found) {
      if (found.organisationId === org) {
        run.people.set(p.id, found.id);
        run.report.people.matched++;
      } else {
        // An address that is someone's in another organisation here: their authorship is the importer's.
        run.people.set(p.id, run.importer.id);
        run.elsewhere.add(p.id);
        run.report.people.elsewhere.push(p.email);
      }
      continue;
    }
    const [taken] = await run.db.select({ id: users.id }).from(users).where(eq(users.id, p.id));
    const id = taken ? newId("usr") : p.id;
    await run.db.insert(users).values({ id, organisationId: org, kind: p.kind, email: p.email.toLowerCase(), name: p.name, role: "member", deactivatedAt: p.deactivated ? new Date() : null });
    run.people.set(p.id, id);
    run.report.people.created++;
    if (p.role === "admin") run.report.people.wereAdmins.push(p.email);
    if (p.kind === "agent" && p.ownerUserId) owners.push([id, p.ownerUserId]);
  }
  for (const [agentId, ownerId] of owners) {
    const owner = run.people.get(ownerId);
    if (owner) await run.db.execute(sql`UPDATE users SET owner_user_id = ${owner} WHERE id = ${agentId} AND EXISTS (SELECT 1 FROM users WHERE id = ${owner} AND kind = 'person')`);
  }
}

const who = (run: Run, id: string | null) => (id ? (run.people.get(id) ?? null) : null);

/**
 * v5's space types: each matched to the type here with its key, else the one answering to its legacy kind, else made
 * as the archive has it (a link another type here already holds is left off, and said so). A type here is never
 * changed by an import: its names and settings are this organisation's.
 */
async function importSpaceTypes(run: Run, list: ArchiveSpaceType[]): Promise<void> {
  const org = run.importer.organisationId;
  for (const t of list) {
    const here = (await spaceTypeBy(run.db, org, { key: t.key })) ?? (isLegacyKind(t.legacyKind) ? await spaceTypeBy(run.db, org, { legacyKind: t.legacyKind }) : null);
    if (here) {
      run.types.set(t.key, here);
      run.report.spaceTypes.push({ key: t.key, outcome: "matched", ...(here.key !== t.key ? { note: `It is ${here.plural} (${here.key}) here.` } : {}) });
      continue;
    }
    const link = t.link ? (SPACE_LINK_TARGETS.find((l) => l.app === t.link!.app && l.recordType === t.link!.recordType) ?? null) : null;
    const [linkTaken] = link ? await run.db.select({ id: spaceTypes.id }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, org), eq(spaceTypes.linkApp, link.app), eq(spaceTypes.linkRecordType, link.recordType))) : [];
    const look = t.look === "emoji" && parseEmoji(t.emoji ?? "") ? "emoji" : t.look === "face" ? "face" : "icon";
    await makeDefaultType(run.db, org, {
      key: t.key,
      singular: t.singular.slice(0, 40),
      plural: t.plural.slice(0, 40),
      position: t.position,
      railCap: t.railCap,
      goLetters: t.goLetters,
      look,
      icon: look === "icon" ? (isSpaceIconName(t.icon) ? t.icon : "shelf") : null,
      emoji: look === "emoji" ? parseEmoji(t.emoji ?? "") : null,
      linkApp: linkTaken ? null : (link?.app ?? null),
      linkRecordType: linkTaken ? null : (link?.recordType ?? null),
      holdsRooms: t.holdsRooms,
      outsideSharing: t.outsideSharing,
      forOneParty: t.forOneParty,
      defaultVisibility: t.defaultVisibility,
      graphSlot: t.graphSlot,
      columns: COLLECTION_COLUMNS.filter((c) => t.columns.includes(c)),
      legacyKind: isLegacyKind(t.legacyKind) ? t.legacyKind : null,
      // An archive made before 0049 says nothing: its AI could only suggest, so its type comes in so (0049).
      agents: isAgentReach(t.agents) ? t.agents : "suggest",
    });
    const made = await spaceTypeBy(run.db, org, { key: t.key });
    if (!made) throw new Error(`import: the space type ${t.key} could not be made`);
    run.types.set(t.key, made);
    run.report.spaceTypes.push({ key: t.key, outcome: "created", ...(linkTaken ? { note: `Another type here links to a ${link!.app} ${link!.recordType}, so ${made.plural} links to nothing.` } : {}) });
  }
}

/**
 * The type a space of the archive takes here, and its mechanism: v5's by its key (`space-types.json`); before v5,
 * through the legacy kind (a mirrored space takes the team type, as 0043 gave them), the type answering to it here,
 * or, when the organisation no longer has one, that kind's default made again, said in the report.
 */
async function typeHere(run: Run, s: ArchiveSpace): Promise<{ kind: SpaceKind; type: SpaceType } | { refused: string }> {
  if (s.type !== undefined) {
    const type = s.type ? run.types.get(s.type) : undefined;
    if (!type) return { refused: `Its space type ${s.type ?? "(none)"} is not in the archive's space-types.json.` };
    return { kind: s.kind === "mirrored" ? "mirrored" : "shared", type };
  }
  const legacy: LegacySpaceKind = isLegacyKind(s.kind) ? s.kind : "team";
  const cached = run.types.get(`legacy:${legacy}`);
  if (cached) return { kind: s.kind === "mirrored" ? "mirrored" : "shared", type: cached };
  const org = run.importer.organisationId;
  let type = await spaceTypeBy(run.db, org, { legacyKind: legacy });
  if (!type) {
    const values = defaultForLegacyKind(legacy);
    await makeDefaultType(run.db, org, values);
    type = (await spaceTypeBy(run.db, org, { legacyKind: legacy })) ?? (await spaceTypeBy(run.db, org, { key: values.key }));
    if (!type) return { refused: `This organisation has no type for the archive's ${legacy} spaces, and its default could not be made again (another type here holds its key).` };
    run.report.spaceTypes.push({ key: type.key, outcome: "created", note: `This organisation had no type for the archive's ${legacy} spaces, so ${type.plural} was made again as it starts.` });
  } else run.report.spaceTypes.push({ key: type.key, outcome: "matched" });
  run.types.set(`legacy:${legacy}`, type);
  return { kind: s.kind === "mirrored" ? "mirrored" : "shared", type };
}

async function importSpace(run: Run, s: ArchiveSpace): Promise<void> {
  const { db, importer, report } = run;
  const org = importer.organisationId;
  const skip = (note: string) => {
    run.spaces.set(s.id, null);
    report.spaces.push({ id: s.id, name: s.name, outcome: "skipped", note });
  };
  if (s.kind === "personal") {
    if (who(run, s.ownerId) !== importer.id) return skip("A personal space is its owner's alone: only its owner imports it.");
    const id = await ensurePersonalSpace(db, importer);
    run.spaces.set(s.id, id);
    report.spaces.push({ id, name: s.name, outcome: "personal", note: "Into your own personal space." });
    return;
  }
  const [existing] = await db.select({ organisationId: spaces.organisationId }).from(spaces).where(eq(spaces.id, s.id));
  if (existing) {
    if (existing.organisationId !== org) return skip("Its id belongs to a space in another organisation on this install.");
    const view = await getSpace(db, importer, { id: s.id });
    if (!view || !canEditPages(view)) return skip("It is here already, and you cannot edit it.");
    run.spaces.set(s.id, s.id);
    report.spaces.push({ id: s.id, name: s.name, outcome: "existing", slug: view.slug });
    return;
  }
  const typed = await typeHere(run, s);
  if ("refused" in typed) return skip(typed.refused);
  const { kind, type } = typed;
  const notes: string[] = [];
  // Its look, as far as this install reads it: an icon it knows, one emoji, a hue, and a logo that passes `readLogo`.
  const look = s.look ?? null;
  const icon = look?.icon && isSpaceIconName(look.icon) ? look.icon : null;
  const emoji = !icon && look?.emoji ? parseEmoji(look.emoji) : null;
  const hue = look?.hue && isPersonHue(look.hue) ? look.hue : null;
  const logoBytes = look?.logo ? Buffer.from(look.logo.base64, "base64") : null;
  const logo = logoBytes ? await readLogo(logoBytes) : null;
  if (look?.logo && (!logo?.ok || logo.sha256 !== look.logo.sha256)) notes.push("Its logo was not an image Vulpes takes, so it has none.");
  const slug = await db.transaction(async (tx) => {
    const slug = await uniqueSlug(tx, org, s.slug);
    if (slug !== s.slug) notes.push(`Its slug ${s.slug} was taken here, so it is ${slug}: links written as ${s.slug}:Page do not reach it.`);
    let linkedRecordId = (s.linkedRecordId ?? s.fennecCompanyId ?? null) || null;
    if (linkedRecordId && !type.link) {
      notes.push(`${type.plural} links to no record here, so it is not linked.`);
      linkedRecordId = null;
    }
    if (linkedRecordId) {
      const [taken] = await tx.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org), eq(spaces.typeId, type.id), eq(spaces.linkedRecordId, linkedRecordId)));
      if (taken) {
        notes.push(`Its record already has a space in ${type.plural} here, so it is not linked to it.`);
        linkedRecordId = null;
      }
    }
    await tx.insert(spaces).values({
      id: s.id,
      organisationId: org,
      kind,
      typeId: type.id,
      icon,
      emoji,
      hue,
      slug,
      name: s.name,
      visibility: s.visibility,
      createdBy: who(run, s.createdBy),
      createdChannel: s.createdChannel,
      aiWritesDirectly: s.aiWritesDirectly,
      linkedRecordId,
      createdAt: new Date(s.createdAt),
      uploadQuotaMb: s.uploadQuotaMb ?? null,
      // Absent from archives made before v3: the install's default, as 0021, 0018, 0030 and 0035 gave every space.
      ...(s.allowOutsideSharing !== undefined ? { allowOutsideSharing: s.allowOutsideSharing } : {}),
      ...(s.graphColour !== undefined ? { graphColour: s.graphColour } : {}),
      ...(s.commentsFrom ? { commentsFrom: s.commentsFrom } : {}),
      ...(s.suggestionsFrom ? { suggestionsFrom: s.suggestionsFrom } : {}),
      ...(s.reviewAsks ? { reviewAsks: s.reviewAsks } : {}),
      ...(s.offerOrganisationTemplates !== undefined ? { offerOrganisationTemplates: s.offerOrganisationTemplates } : {}),
      // Absent from archives made before v4: on, as 0039 gave every space.
      ...(s.askReads !== undefined ? { askReads: s.askReads } : {}),
    });
    const rights = new Map<string, SpaceRight>();
    const rank: Record<SpaceRight, number> = { read: 0, edit: 1, manage: 2 };
    for (const m of s.members) {
      const id = who(run, m.userId);
      if (id && (!rights.has(id) || rank[m.right] > rank[rights.get(id)!])) rights.set(id, m.right);
    }
    const mine = spaceRightFor({ visibility: s.visibility, memberRight: rights.get(importer.id) ?? null }, importer);
    if (!mine || !spaceRightIncludes(mine, "edit")) {
      rights.set(importer.id, "manage");
      notes.push("You manage it, beside its own managers, since you imported it.");
    }
    for (const [userId, spaceRight] of rights) {
      const m = s.members.find((x) => who(run, x.userId) === userId);
      await tx.insert(spaceMembers).values({ organisationId: org, spaceId: s.id, userId, spaceRight, ...(m ? { createdAt: new Date(m.createdAt) } : {}) });
    }
    const rows = await tx
      .select({ id: users.id, right: spaceMembers.spaceRight, kind: users.kind, deactivatedAt: users.deactivatedAt })
      .from(spaceMembers)
      .innerJoin(users, eq(users.id, spaceMembers.userId))
      .where(eq(spaceMembers.spaceId, s.id));
    if (!hasHumanManager(rows.map((r) => ({ id: r.id, right: r.right, status: memberStatus(r), agent: r.kind === "agent" })))) {
      await tx.update(spaceMembers).set({ spaceRight: "manage" }).where(and(eq(spaceMembers.spaceId, s.id), eq(spaceMembers.userId, importer.id)));
      notes.push("Nobody active here managed it, so you do.");
    }
    if (logoBytes && logo?.ok && logo.sha256 === look!.logo!.sha256) {
      await tx.insert(spaceLogos).values({ organisationId: org, spaceId: s.id, source: "upload", bytes: logoBytes, type: logo.type, sha256: logo.sha256 });
    }
    if (linkedRecordId) await linkedRecordChanged(tx, org, s.id);
    return slug;
  });
  run.spaces.set(s.id, s.id);
  if (s.kind === "mirrored" && s.mirror) run.mirrors.push({ spaceId: s.id, mirror: s.mirror });
  report.spaces.push({ id: s.id, name: s.name, outcome: "created", slug, ...(notes.length ? { note: notes.join(" ") } : {}) });
}

/** One page and all its versions, in one transaction: here whole, or not at all. */
async function importPage(run: Run, p: Pending): Promise<void> {
  const { db, store, report } = run;
  const org = run.importer.organisationId;
  const page = p.page;
  const spaceId = run.spaces.get(page.spaceId);
  if (!spaceId) {
    report.pages.skipped++;
    return;
  }
  const size = (hash: string) => {
    const n = run.blobSizes.get(hash);
    if (n === undefined) throw new Error(`the archive holds no bytes for ${hash}`);
    return n;
  };
  try {
    const outcome = await db.transaction(async (tx) => {
      const [existing] = await tx.select({ organisationId: pages.organisationId }).from(pages).where(eq(pages.id, page.id));
      if (existing) return existing.organisationId === org ? "existing" : "elsewhere";
      // Its key, where the space has it free among its live pages (a trashed page's frees it), under the tree lock (0047).
      let key = page.key && PAGE_KEY.test(page.key) ? page.key : null;
      if (key && !page.trashedAt) {
        await lockSpace(tx, spaceId);
        if (await keyHolder(tx, spaceId, key)) {
          report.keysLeftOff.push({ pageId: page.id, key });
          key = null;
        }
      }
      await tx.insert(pages).values({
        id: page.id,
        organisationId: org,
        spaceId,
        parentId: page.parentId && run.here.has(page.parentId) ? page.parentId : null,
        sortKey: page.sortKey,
        kind: page.kind,
        title: page.title,
        aliases: page.aliases,
        createdAt: new Date(page.createdAt),
        trashedAt: page.trashedAt ? new Date(page.trashedAt) : null,
        importKey: page.importKey,
        clientMeta: page.clientMeta,
        madeAsFolder: page.madeAsFolder ?? false,
        templateScope: page.templateScope ?? null,
        key,
        // What it was marked (0059); an archive from before marks says it in client_meta, as 0059 read it.
        ...(page.confidential === undefined ? classificationOf(page.clientMeta) : { audience: isAudience(page.audience) ? page.audience : null, confidential: typeof page.confidential === "boolean" ? page.confidential : null }),
      });
      for (const hash of page.images) {
        await holdBlob(tx, store, { hash, size: size(hash) });
        await referenceFromPage(tx, { organisationId: org, pageId: page.id, hash });
      }
      let made = 0;
      let purged = 0;
      const kept = p.versions.filter((v) => v.content !== "withheld");
      const names = versionNames(kept);
      const renamed: ArchiveImportReport["renamed"] = [];
      await withPageLock(tx, page.id, async (ptx) => {
        for (const v of [...kept].sort((a, b) => a.number - b.number)) {
          const name = names.get(v.number) ?? v.name;
          if (name !== v.name) renamed.push({ pageId: page.id, version: v.number, from: v.name!, to: name! });
          const authorIds = v.authorIds.map((a) => who(run, a) ?? run.importer.id);
          if (v.content === "purged") {
            await ptx.insert(versions).values({
              id: v.id,
              organisationId: org,
              pageId: page.id,
              number: v.number,
              authorIds,
              channel: v.channel,
              mcpSessionId: v.mcpSessionId,
              note: v.note,
              name,
              createdAt: new Date(v.createdAt),
              purgedAt: new Date(v.purgedAt ?? v.createdAt),
              sourceCommit: v.sourceCommit,
              importedAuthor: v.importedAuthor ?? null,
              importedBy: who(run, v.importedBy ?? null),
            });
            purged++;
            continue;
          }
          if (v.content === "file") await holdBlob(ptx, store, { hash: v.blobHash!, size: size(v.blobHash!) });
          if (v.content === "markdown" && v.markdown === undefined) throw new Error(`version ${v.number} has no text in the archive`);
          const artifact = page.kind === "artifact" && v.content === "file";
          await insertVersion(ptx, {
            organisationId: org,
            pageId: page.id,
            ...(artifact
              ? { artifact: { hash: v.blobHash!, hits: await scanArtifact(store, v) } }
              : v.content === "file"
                ? { file: { hash: v.blobHash!, name: v.fileName } }
                : { markdown: v.markdown! }),
            authorIds,
            channel: v.channel,
            mcpSessionId: v.mcpSessionId,
            note: v.note,
            name,
            ...(v.importedAuthor || v.importedBy ? { imported: { by: who(run, v.importedBy ?? null), author: v.importedAuthor ?? null } } : {}),
            kept: { id: v.id, number: v.number, createdAt: new Date(v.createdAt), sourceCommit: v.sourceCommit },
          });
          for (const hash of v.refs) {
            await holdBlob(ptx, store, { hash, size: size(hash) });
            await referenceFromVersion(ptx, { organisationId: org, versionId: v.id, hash });
          }
          if (artifact && v.artifact) {
            const assets = v.artifact.assets.filter((a) => !a.withheld && v.refs.includes(a.hash));
            if (assets.length) await ptx.insert(artifactAssets).values(assets.map((a) => ({ organisationId: org, versionId: v.id, path: a.path, blobHash: a.hash, contentType: a.contentType, size: a.size })));
            const { sections, readerFields, dropped, sandboxFlag, sandboxFlaggedAt } = v.artifact;
            await ptx.insert(artifactMeta).values({ organisationId: org, versionId: v.id, sections, readerFields, dropped, sandboxFlag, sandboxFlaggedAt: sandboxFlaggedAt ? new Date(sandboxFlaggedAt) : null });
          }
          made++;
        }
      });
      // History, not news: nothing the versions just made would announce is announced.
      await tx
        .update(jobOutbox)
        .set({ status: "done", doneAt: new Date(), lockedBy: null, lockedAt: null, leaseExpiresAt: null })
        .where(and(inArray(jobOutbox.kind, [...CONSUMED_EVENTS]), eq(jobOutbox.status, "pending"), sql`${jobOutbox.payload}->>'organisationId' = ${org}`, sql`${jobOutbox.payload}->>'pageId' = ${page.id}`));
      report.versions.imported += made;
      report.versions.purged += purged;
      report.renamed.push(...renamed);
      return "imported";
    });
    if (outcome === "elsewhere") {
      report.pages.skipped++;
      report.problems.push(`"${page.title}" (${page.id}): its id belongs to a page in another organisation on this install.`);
      return;
    }
    run.here.add(page.id);
    if (outcome === "existing") report.pages.existing++;
    else {
      report.pages.imported++;
      if (typeof page.renditionOf === "string" && page.kind === "file") run.renditions.push({ file: page.id, doc: page.renditionOf });
    }
  } catch (e) {
    report.pages.skipped++;
    report.problems.push(`"${page.title}" (${page.id}): ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Each version's name here, where 0034 would have changed it (`versions_page_name_unique`): of the
 * versions sharing a name ignoring case, the newest keeps it, and each older one, newest first, takes
 * the first of " (2)", " (3)"... no version of the page has. Only the changed ones, by number.
 */
export function versionNames(vs: ReadonlyArray<{ number: number; name: string | null }>): Map<number, string> {
  const names = new Map(vs.flatMap((v) => (v.name ? [[v.number, v.name] as const] : [])));
  const taken = (name: string) => [...names.values()].some((n) => n.toLowerCase() === name.toLowerCase());
  const groups = new Map<string, number[]>();
  for (const [number, name] of names) groups.set(name.toLowerCase(), [...(groups.get(name.toLowerCase()) ?? []), number]);
  const renamed = new Map<number, string>();
  for (const key of [...groups.keys()].sort()) {
    const [, ...older] = groups.get(key)!.sort((a, b) => b - a);
    for (const number of older) {
      const name = names.get(number)!;
      let n = 2;
      while (taken(`${name} (${n})`)) n++;
      names.set(number, `${name} (${n})`);
      renamed.set(number, `${name} (${n})`);
    }
  }
  return renamed;
}

/**
 * An artifact's version scanned again as it arrives (§16.4), as its save scans it: its HTML and every
 * text file it came with. The archive withheld any version that was flagged, so this finds nothing
 * unless the archive was written by hand.
 */
async function scanArtifact(store: BlobStore, v: ArchiveVersion): Promise<CredentialHit[]> {
  const hits: CredentialHit[] = [...findCredentials(await readText(store, v.blobHash!))];
  for (const a of v.artifact?.assets ?? []) {
    const t = keptType(a.path);
    if (a.withheld || !scansAsText(t.category, a.contentType) || (t.category === "other" && a.size > EXTRACT_MAX_BYTES) || !v.refs.includes(a.hash)) continue;
    hits.push(...findCredentials(scanText(await readBytes(store, a.hash))));
  }
  return hits;
}

/** Rows written per transaction from a records entry. */
const RECORD_BATCH = 500;

/** One records entry (`records.ts`), a batch at a time: each row's people mapped and its parents checked, then written. */
async function importRecords(run: Run, spec: RecordSpec, body: AsyncIterable<Buffer>): Promise<void> {
  const tally = (run.report.records[spec.name] ??= { imported: 0, existing: 0, leftOut: 0 });
  let batch: Array<Record<string, unknown>> = [];
  for await (const line of lines(body)) {
    batch.push(JSON.parse(line) as Record<string, unknown>);
    if (batch.length === RECORD_BATCH) {
      await importRecordBatch(run, spec, batch, tally);
      batch = [];
    }
  }
  if (batch.length) await importRecordBatch(run, spec, batch, tally);
}

const WHY_MISSING: Record<RefKind, string> = {
  page: "its page is not here (outside the archive, or not imported)",
  version: "its version is not here (withheld by the exporter, or not imported)",
  space: "its space was not imported",
  room: "its room is not here",
  item: "its room item is not here",
  invitee: "its invitee is not here",
  visit: "its visit is not here",
  question: "its question is not here",
  "visit-item": "its visit's item is not here",
  step: "its gate step is not here",
  share: "its share is not here",
  "data-room-import": "its data room import is not here",
  thread: "its comment thread is not here",
  comment: "its comment is not here",
  proposal: "its suggestion is not here",
  revert: "its revert is not here",
};

async function importRecordBatch(run: Run, spec: RecordSpec, lines: Array<Record<string, unknown>>, tally: { imported: number; existing: number; leftOut: number }): Promise<void> {
  const org = run.importer.organisationId;
  const cols = getTableColumns(spec.table) as Record<string, PgColumn>;
  const leave = (row: Record<string, unknown>, why: string) => {
    tally.leftOut++;
    run.report.leftOut.push({ record: spec.name, key: keyOf(row, spec.key), why });
  };
  const rows = lines.map((l) => decodeRecord(spec, l, org));
  // What is here of the pages and versions they name.
  const named = (kind: "page" | "version") => [...new Set(rows.flatMap((r) => spec.refs.filter((x) => x.kind === kind).map((x) => r[x.cols[0]!]).filter((v): v is string => typeof v === "string")))];
  const versionIds = named("version");
  const versionsHere = new Set(
    versionIds.length ? (await run.db.select({ id: versions.id }).from(versions).where(and(eq(versions.organisationId, org), inArray(versions.id, versionIds)))).map((v) => v.id) : [],
  );
  const isHere = (kind: RefKind, value: string): boolean =>
    kind === "page" ? run.here.has(value) : kind === "version" ? versionsHere.has(value) : (run.have.get(kind)?.has(value) ?? false);

  const ready: Array<Record<string, unknown>> = [];
  rows: for (const row of rows) {
    for (const p of spec.people) {
      const id = row[p.col];
      if (typeof id !== "string") continue;
      if (p.own && (!run.people.has(id) || run.elsewhere.has(id))) {
        leave(row, "its person is not here as themselves (their address is someone's in another organisation here)");
        continue rows;
      }
      row[p.col] = who(run, id) ?? (p.required ? run.importer.id : null);
    }
    for (const p of spec.peopleInJson ?? []) {
      const json = row[p.col] as Record<string, unknown> | null;
      if (json && typeof json[p.key] === "string") row[p.col] = { ...json, [p.key]: who(run, json[p.key] as string) };
    }
    for (const r of spec.refs) {
      const values = r.cols.map((c) => row[c]);
      if (values.every((v) => v === null || v === undefined)) {
        // Null in a column that may not be: the exporter cleared it, since it named a page outside the archive.
        if (r.cols.some((c) => cols[c]!.notNull) || (r.unlessSet !== undefined && row[r.unlessSet] == null)) {
          leave(row, WHY_MISSING[r.kind]);
          continue rows;
        }
        continue;
      }
      if (r.kind === "space") {
        const here = run.spaces.get(values[0] as string);
        if (here) row[r.cols[0]!] = here;
        else if (r.missing === "leave") {
          leave(row, WHY_MISSING.space);
          continue rows;
        } else row[r.cols[0]!] = null;
        continue;
      }
      if (isHere(r.kind, r.cols.length > 1 ? keyOf(row, r.cols) : (values[0] as string))) continue;
      if (r.missing === "clear") for (const c of r.cols) row[c] = null;
      else {
        leave(row, WHY_MISSING[r.kind]);
        continue rows;
      }
    }
    ready.push(row);
  }
  if (!ready.length) return;

  const keyCols = spec.key.map((k) => cols[k]!);
  const inserted = new Set(
    (
      (await run.db.transaction((tx) =>
        tx
          .insert(spec.table)
          .values(ready)
          .onConflictDoNothing()
          .returning(Object.fromEntries(spec.key.map((k) => [k, cols[k]!]))),
      )) as Array<Record<string, unknown>>
    ).map((r) => keyOf(r, spec.key)),
  );
  const present = new Set(
    (
      (await run.db
        .select(Object.fromEntries(spec.key.map((k) => [k, cols[k]!])))
        .from(spec.table)
        .where(and(eq(cols.organisationId!, org), or(...ready.map((r) => and(...keyCols.map((c, i) => eq(c, r[spec.key[i]!])))))))) as Array<Record<string, unknown>>
    ).map((r) => keyOf(r, spec.key)),
  );
  for (const row of ready) {
    const k = keyOf(row, spec.key);
    if (inserted.has(k)) tally.imported++;
    else if (present.has(k)) tally.existing++;
    else leave(row, "it clashes with a row here of another organisation, or one of its links is already another's here");
  }
  if (spec.is) {
    const set = run.have.get(spec.is) ?? new Set<string>();
    for (const k of present) set.add(k);
    run.have.set(spec.is, set);
  }
}

/**
 * The link map, applied to every page of the archive that is here: imported by this run, or by an
 * earlier one that stopped before its link map (a page an earlier run finished matches already, and
 * is left alone). Their links were rebuilt from their latest versions as each was made; what a link resolved to also depends on what else existed then (a page
 * in the trash, two pages of one title), so each is set to what the archive says it resolved to,
 * where that page is here, and dated as the archive dates it. A link the archive says pointed outside
 * it is left as resolved here.
 */
async function reconcileLinks(run: Run, body: AsyncIterable<Buffer>): Promise<void> {
  const org = run.importer.organisationId;
  await run.db.transaction(async (tx) => {
    for await (const line of lines(body)) {
      const l = JSON.parse(line) as ArchiveLink;
      if (!run.here.has(l.fromPageId)) continue;
      const [row] = await tx
        .select({ toPageId: links.toPageId, targetSpaceId: links.targetSpaceId, since: links.since })
        .from(links)
        .where(and(eq(links.organisationId, org), eq(links.fromPageId, l.fromPageId), eq(links.ordinal, l.ordinal), eq(links.target, l.target)));
      if (!row) {
        run.report.links.missing++;
        continue;
      }
      // When it first appeared (0018) is the archive's: rebuilt here, a link renamed in its history would date from the rename.
      const since = l.since ? new Date(l.since) : row.since;
      if (l.outside) {
        if (since.getTime() !== row.since.getTime())
          await tx.update(links).set({ since }).where(and(eq(links.organisationId, org), eq(links.fromPageId, l.fromPageId), eq(links.ordinal, l.ordinal)));
        continue;
      }
      const toPageId = l.toPageId && run.here.has(l.toPageId) ? l.toPageId : null;
      const targetSpaceId = (l.targetSpaceId && run.spaces.get(l.targetSpaceId)) || row.targetSpaceId;
      if (row.toPageId === toPageId && row.targetSpaceId === targetSpaceId && row.since.getTime() === since.getTime()) continue;
      await tx
        .update(links)
        .set({ toPageId, targetSpaceId, since })
        .where(and(eq(links.organisationId, org), eq(links.fromPageId, l.fromPageId), eq(links.ordinal, l.ordinal)));
      run.report.links.reconciled++;
    }
  });
}
