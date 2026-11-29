/**
 * `library-export.v5` (design §5.5): what an export holds and where, shared by the exporter
 * (`export.ts`) and the importer (`lib/import/archive.ts`). A gzipped tar (`tar.ts`) whose entries
 * come in this order, so an importer reading it front to back always has what an entry refers to:
 *
 *   format.json                      what this is: the format, when, of what, by whom, and its notes (`NOTES`)
 *   people.json                      everyone a row below names: authors, members, owners, creators
 *   space-types.json                 v5: the space types the spaces below are of (0043), with their names, sidebar,
 *                                    look, link, capabilities and columns
 *   spaces/<spaceId>.json            each space, with its members, its settings (whether Ask may read it among
 *                                    them, v4), and a mirrored space's mirror (never its credential or webhook
 *                                    secret) (all spaces before any page)
 *   blobs/<sha256>                   a file's bytes, once, just before the first entry that uses them
 *   pages/<pageId>/page.json         each page, parents before children, with the images it holds, its template mark
 *                                    and, for a PDF or Word copy of a doc, that doc (its rendition mark, 0078)
 *   pages/<pageId>/versions/<n>.json every version's facts (number, authors, channel, time, name...), and an
 *                                    artifact's asset map and what its save read from its HTML
 *   pages/<pageId>/versions/<n>.md   a doc version's text, exactly as stored
 *   records/<name>.ndjson            the records, one row a line, in `RECORDS`' order (`records.ts`): phase 2's
 *                                    (brand, presets, cuts, render provenance, shares, and every room's
 *                                    history) and phase 3's (comments and their mentions, proposals with
 *                                    their changes and review threads, watches, AI sessions and their
 *                                    reverts, and in a whole-organisation export each person's notice
 *                                    settings and choices and the organisation's defaults) and phase 4's (in a
 *                                    whole-organisation export, Ask's switch and each product's suite links
 *                                    switch; a room's references ride in its items, with their hashes)
 *   links.ndjson                     the link map: each link of each page's latest version, and what it resolves
 *                                    to (a page here, or, v4, a record in Fennec, Arctic or Corsac by its id)
 *   manifest.ndjson                  last: a header line, one line per entry above with its SHA-256 and
 *                                    size, and one line per version, image, comment, thread or proposal
 *                                    withheld (§16.4) with the reason
 *
 * Ids are Library's own and stable: an import keeps them. A version that may not leave (credential
 * flagged, or a file not scanned) has its facts entry and no content, and is listed as withheld. A
 * picture or a film is never held for not being scanned (lib/files/types.ts): an image in a doc goes in
 * its page's `images`, and an artifact's images and videos go with it as its text assets (styles,
 * scripts, SVG), scanned with it, do; an asset Vulpes reads no text from otherwise (a font) is listed as
 * withheld and its bytes are not in the archive. A flagged comment, a thread whose quote is flagged
 * and a proposal holding a credential stay behind the same way, and are listed. A purged version has its
 * facts and `content: "purged"`. A new kind of entry is a new format version: an importer refuses an
 * archive holding entries it does not know rather than leave them behind, and reads every format before
 * its own (v1 is v2 without its records and asset maps; v2 is v3 without phase 3's records, spaces'
 * collaboration settings and template marks; v3 is v4 without Ask's and the suite's switches, a space's
 * `askReads` and a link's record; v4 is v5 without space types: each space's `kind` is a legacy kind, read through
 * the type that answers to it, and a client space's link is `fennecCompanyId`).
 *
 * **A space's type** (v5) goes as its key, its types in `space-types.json` before any space, and its look with it: its
 * icon or emoji, its hue, and a logo a manager uploaded, as base64. The logo copied from its linked record (Fennec's
 * brand kit) never goes: the importing install reads it again from its own Fennec.
 *
 * **Ask's log never leaves** (`ask_answers`: who asked, when, and which versions were sent and cited). It holds
 * no question or answer text, and it is the install's record of what went to a model, not the organisation's
 * content. An answer someone saved as a page is a page, and goes as one.
 *
 * **A room's references** (0041) go as what the room holds of them: the product, the document's id there,
 * Fennec's version id, the SHA-256 it was pinned with and its title, never the document's bytes, which Library
 * never stored. Each view asks the source again, so a reference opens only where the same Fennec or Corsac is
 * paired again and still says yes (`NOTES` says so).
 *
 * **An archive holds working links** (`NOTES`): share links, room invitations and room join links are
 * here as their tokens' SHA-256, as the install keeps them, so the install that imports one answers the
 * same links. That is what lets a room move to another install without sending every link again.
 */
import type { Role, SpaceRight, Visibility } from "@codefox/shared/access";
import type { AgentReach, ClientMeta, CollaborationFrom, LegacySpaceKind, PageKind, ReviewAsks, SpaceChannel, SpaceKind, SpaceTypeLook, TemplateScope, VersionChannel } from "@/lib/db/schema";

export const FORMAT = "library-export.v5";
/** Every format the importer reads, oldest first. */
export const FORMATS = ["library-export.v1", "library-export.v2", "library-export.v3", "library-export.v4", FORMAT] as const;
export type FormatName = (typeof FORMATS)[number];

/** What every archive says about itself, in its `format.json`, for whoever holds it. */
export const NOTES = [
  "This archive holds working links. Every share link, room invitation and room join link is in it as the SHA-256 of its token, and share passwords as their hashes, exactly as Vulpes keeps them, so an install that imports it answers the same links: whoever holds one reaches what it shares there. Keep the archive as safely as the install itself, and revoke the links on one side once a move is done.",
  "Never in it: verification codes, visitors' sessions, frame tokens, rate limits, the job queue, anyone's inbox, mirrors' credentials and webhook secrets, and the Fennec and Corsac pairings' secrets. A room's Fennec deal and Corsac documents are kept by their ids, which mean something only once the same Fennec and Corsac are paired again.",
  "Versions, images and artifact files that may not leave (§16.4) are not in it, nor a comment, a thread or a suggestion holding something shaped like a credential: the manifest lists each, with why.",
  "It holds people's notification settings: what they watch, and, in an export of the whole organisation, each person's choices for every kind of notice, their digest and time zone, and the organisation's defaults. Nobody's inbox, no digest sent and no record of who was told what is in it, and importing it tells nobody anything.",
  "A room may show documents Fennec and Corsac keep, by reference. Each is in it as the product, the document's id there and the SHA-256 it was pinned with, never the document itself, which Vulpes never stored. A reference asks its source again at every view, so it opens only in an install paired with the same Fennec or Corsac, and only while that product still says yes; anywhere else its visitors read that it is not available. Links into Fennec, Arctic and Corsac records are the same: kept by their ids, shown only where the same products answer for them.",
  "Ask's log (who asked, when, and which versions went to the AI and were cited) is never in it; it holds no question or answer text. An answer someone saved as a page is a page, and is in it as one. In an export of the whole organisation, Ask's switch and each product's links switch are in it as they were set.",
];

export const entry = {
  format: "format.json",
  people: "people.json",
  spaceTypes: "space-types.json",
  space: (id: string) => `spaces/${id}.json`,
  blob: (hash: string) => `blobs/${hash}`,
  page: (id: string) => `pages/${id}/page.json`,
  version: (pageId: string, n: number) => `pages/${pageId}/versions/${n}.json`,
  text: (pageId: string, n: number) => `pages/${pageId}/versions/${n}.md`,
  records: (name: string) => `records/${name}.ndjson`,
  links: "links.ndjson",
  manifest: "manifest.ndjson",
};

const ID = "[0-9A-Za-z_]{1,40}";
/** Each entry name, as the importer reads it. */
export const ENTRY = {
  space: new RegExp(`^spaces/(${ID})\\.json$`),
  blob: /^blobs\/([0-9a-f]{64})$/,
  page: new RegExp(`^pages/(${ID})/page\\.json$`),
  version: new RegExp(`^pages/(${ID})/versions/([1-9][0-9]{0,8})\\.json$`),
  text: new RegExp(`^pages/(${ID})/versions/([1-9][0-9]{0,8})\\.md$`),
  records: /^records\/([a-z][a-z-]{0,39})\.ndjson$/,
};

export type ExportScope = { kind: "space"; spaceId: string } | { kind: "organisation" };

export interface ArchiveFormat {
  format: FormatName;
  exportedAt: string;
  scope: ExportScope;
  organisation: { id: string; name: string; domain: string };
  exportedBy: string;
  /** What the archive says about itself (`NOTES`); absent from v1. */
  notes?: string[];
  /** v1 only: what it could not hold yet (comments, proposals, shares, rooms). */
  notYet?: string[];
}

export interface ArchivePerson {
  id: string;
  email: string;
  name: string;
  kind: "person" | "agent";
  role: Role;
  ownerUserId: string | null;
  deactivated: boolean;
}

/** A space type (v5, `space-types.json`), as lib/spaces/types.ts defines one. */
export interface ArchiveSpaceType {
  key: string;
  singular: string;
  plural: string;
  position: number;
  railCap: number | null;
  goLetters: boolean;
  look: SpaceTypeLook;
  icon: string | null;
  emoji: string | null;
  link: { app: string; recordType: string } | null;
  holdsRooms: boolean;
  outsideSharing: boolean;
  forOneParty: boolean;
  defaultVisibility: Visibility;
  graphSlot: number;
  columns: string[];
  legacyKind: LegacySpaceKind | null;
  /** What AI may do in its spaces (0049); absent from an archive made before it, whose AI could only suggest. */
  agents?: AgentReach;
}

export interface ArchiveSpace {
  id: string;
  /** v5: the mechanism (`personal`, `shared`, `mirrored`); before v5 the space's kind, a legacy kind among them. */
  kind: SpaceKind | LegacySpaceKind;
  /** v5: its type's key in `space-types.json`; null for a personal space. Absent before v5: the legacy kind's type. */
  type?: string | null;
  /** v5: the record its type links to. */
  linkedRecordId?: string | null;
  /** v5: its own look; a logo a manager uploaded goes as base64 (never the one copied from its record). */
  look?: { icon: string | null; emoji: string | null; hue: string | null; logo: { type: string; base64: string; sha256: string } | null };
  slug: string;
  name: string;
  visibility: Visibility;
  ownerId: string | null;
  createdBy: string | null;
  createdChannel: SpaceChannel;
  aiWritesDirectly: boolean;
  /** Before v5: a client space's Fennec company (v5's `linkedRecordId`). */
  fennecCompanyId?: string | null;
  createdAt: string;
  members: Array<{ userId: string; right: SpaceRight; createdAt: string }>;
  /** The space's own upload quota in MB (null: the install's default); absent from archives made before it. */
  uploadQuotaMb?: number | null;
  /** A mirrored space's mirror (§5.7); null or absent for any other space. */
  mirror?: ArchiveMirror | null;
  /** Its managers' settings (§8.4, §7.4, §6.7, §6.8, §7.2); each absent from archives made before v3: the install's default. */
  allowOutsideSharing?: boolean;
  graphColour?: number | null;
  commentsFrom?: CollaborationFrom;
  suggestionsFrom?: CollaborationFrom;
  reviewAsks?: ReviewAsks;
  offerOrganisationTemplates?: boolean;
  /** "Ask may read this space" (0039, §13.2), its managers'; absent from archives made before v4: the install's default, on. */
  askReads?: boolean;
}

/**
 * What a mirrored space follows and how far it got, so an import carries on from there. Never its
 * credential (a token or deploy key, sealed with the exporting install's secret, which an admin sets
 * again) nor its webhook secret (the importing install makes its own, to paste into GitHub).
 */
export interface ArchiveMirror {
  repository: string;
  branch: string;
  paths: string[];
  /** Whether a credential was set: an admin sets it again after an import, or a private repository is not read. */
  hadCredential: boolean;
  /** §5.7's explicit choice: who made it and when; null when only its maker read the space. */
  readersChosen: { by: string; at: string } | null;
  lastCommit: string | null;
  createdBy: string;
  createdAt: string;
  /** Each file at the last commit, and the page it is. */
  files: Array<{ path: string; pageId: string }>;
}

export interface ArchivePage {
  id: string;
  spaceId: string;
  parentId: string | null;
  sortKey: string;
  kind: PageKind;
  title: string;
  aliases: string[];
  createdAt: string;
  trashedAt: string | null;
  importKey: string | null;
  clientMeta: ClientMeta | null;
  /** Made to hold pages (0017). Absent from an archive made before it: false. */
  madeAsFolder?: boolean;
  /** Images the page holds itself (a doc's dropped-in images, §5.4), each a `blobs/` entry before this one. */
  images: string[];
  /** A template, and for whom (0035, §7.2); absent from archives made before v3: an ordinary page. */
  templateScope?: TemplateScope | null;
  /** Its key in its space (0047); absent from archives made before it: no key. */
  key?: string | null;
  /** What it is marked (0059): internal, for clients or null, and confidential (null: never marked); absent before it: what `clientMeta` said. */
  audience?: "internal" | "client" | null;
  confidential?: boolean | null;
  /** The doc this file page is a rendition of (0078), in the same space; absent from archives made before it: none. */
  renditionOf?: string | null;
}

export type WithheldReason = "credential-flagged" | "not-scanned" | "not-yet-scanned";

export interface ArchiveVersion {
  id: string;
  pageId: string;
  number: number;
  authorIds: string[];
  channel: VersionChannel;
  mcpSessionId: string | null;
  note: string | null;
  name: string | null;
  createdAt: string;
  sourceCommit: string | null;
  /** An imported version's git author when nobody had their address, and who imported it; absent from archives made before them. */
  importedAuthor?: string | null;
  importedBy?: string | null;
  /** `markdown`: its `.md` entry follows. `file`: its bytes are `blobs/<blobHash>`. */
  content: "markdown" | "file" | "purged" | "withheld";
  blobHash: string | null;
  fileName: string | null;
  purgedAt: string | null;
  /** Other blobs the version refers to (assets it uses), each a `blobs/` entry before this one. */
  refs: string[];
  withheld: { reason: WithheldReason; detail: string | null } | null;
  /** An artifact's version (§10): its asset map and what its save read from its HTML; absent from v1 and for any other kind. */
  artifact?: ArchiveArtifact | null;
}

/** One file an artifact's HTML names, by its path there. `withheld`: its bytes stayed behind (the manifest says why). */
export interface ArchiveAsset {
  path: string;
  hash: string;
  contentType: string;
  size: number;
  withheld?: true;
}

export interface ArchiveArtifact {
  assets: ArchiveAsset[];
  sections: Array<{ id: string; title: string }>;
  readerFields: string[];
  dropped: Array<{ ref: string; why: "other-origin" | "missing" | "unsupported" }>;
  sandboxFlag: "navigated" | null;
  sandboxFlaggedAt: string | null;
}

export interface ArchiveLink {
  fromPageId: string;
  ordinal: number;
  fromVersion: number;
  target: string;
  /** The page it resolves to, when that page is in the archive. */
  toPageId: string | null;
  /** It resolved to a page outside the archive (another space), which the archive does not name. */
  outside: boolean;
  targetSpaceId: string | null;
  targetTitle: string | null;
  targetAnchor: string | null;
  /** A mirrored file's link to another file by its path, as written (lib/links/paths.ts); absent from archives made before it. */
  targetPath?: string | null;
  linkType: string | null;
  context: string;
  heading: string | null;
  /** When the link first appeared in its page (0018); absent from archives made before it. */
  since?: string;
  /**
   * The record in another product a link names by id (0039, `[[fennec:deal/dl_…|Name]]`), by app id: what the link
   * resolves to instead of a page. Absent from archives made before v4, and null for every other link. An import
   * reads it again from the version's text, as it reads every link.
   */
  record?: { app: string; type: string; id: string } | null;
}

export interface WithheldItem {
  pageId: string;
  /** The version withheld, or the one whose image is; null for an image the page holds itself, or for a comment, thread or proposal. */
  versionId: string | null;
  number: number | null;
  /** An image left behind, by its hash; absent when the item is a version. */
  image?: string;
  /**
   * A comment, a thread (with every comment in it) or a proposal (with its changes and review threads)
   * left behind, by its id (v3). A thread on a proposal left behind goes with it, and is not listed.
   */
  comment?: string;
  thread?: string;
  proposal?: string;
  reason: WithheldReason;
  detail: string | null;
}

export interface ManifestHeader {
  format: FormatName;
  entries: number;
  withheld: number;
  /** `records`: rows per records entry (phase 3's from v3); absent from v1. */
  counts: { spaces: number; pages: number; versions: number; blobs: number; links: number; records?: Record<string, number> };
}

export type ManifestLine = { entry: string; sha256: string; bytes: number } | { withheld: WithheldItem };

/** The words a person reads for each reason a version stayed behind. */
export const WITHHELD_WORDS: Record<WithheldReason, string> = {
  "credential-flagged": "it holds something shaped like a credential (remove it, or a manager releases it with a reason)",
  "not-scanned": "it is a file Vulpes could not read (an archive, a scanned PDF, a font), so it may hold a credential (a manager releases it with a reason)",
  "not-yet-scanned": "it is a file Vulpes has not read yet (export again once it has been)",
};
