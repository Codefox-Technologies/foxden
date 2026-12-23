/**
 * `library-export.v5`: what an export holds, shared by the exporter and the importer. A gzipped tar whose
 * entries come in this order, so an importer reading it front to back always has what an entry refers to:
 * - format.json: what this is, and its notes (`NOTES`)
 * - people.json: everyone a row below names
 * - space-types.json (v5)
 * - spaces/<spaceId>.json: all spaces before any page; never a mirror's credential or webhook secret
 * - blobs/<sha256>: just before the first entry that uses them
 * - pages/<pageId>/page.json: parents before children
 * - pages/<pageId>/versions/<n>.json: every version's facts
 * - pages/<pageId>/versions/<n>.md: a doc version's text, exactly as stored
 * - records/<name>.ndjson: in `RECORDS`' order (records.ts)
 * - links.ndjson: each link of each page's latest version
 * - manifest.ndjson, last: every entry's SHA-256 and size, and what was withheld and why
 * Ids are stable: an import keeps them. A version that may not leave (credential flagged, or a file not
 * scanned) has its facts and no content; a flagged comment, thread or proposal stays behind the same way.
 * A purged version has `content: "purged"`.
 * A new kind of entry is a new format version: an importer refuses entries it does not know rather than
 * leave them behind, and reads every older format. In v4 and before a space has a legacy `kind` in place
 * of a type.
 * Ask's log never leaves, nor a logo copied from a linked record, nor the bytes of a room's reference.
 * Share links, invitations and join links go as their tokens' SHA-256, so the install that imports the
 * archive answers the same links.
 */
import type { Role, SpaceRight, Visibility } from "@codefox/shared/access";
import type { AgentReach, ClientMeta, CollaborationFrom, LegacySpaceKind, PageKind, ReviewAsks, SpaceChannel, SpaceKind, SpaceTypeLook, TemplateScope, VersionChannel } from "@/lib/db/schema";

export const FORMAT = "library-export.v5";
export const FORMATS = ["library-export.v1", "library-export.v2", "library-export.v3", "library-export.v4", FORMAT] as const;
export type FormatName = (typeof FORMATS)[number];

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
  /** A mirrored space's mirror; null or absent for any other space. */
  mirror?: ArchiveMirror | null;
  /** Its managers' settings; each absent from archives made before v3: the install's default. */
  allowOutsideSharing?: boolean;
  graphColour?: number | null;
  commentsFrom?: CollaborationFrom;
  suggestionsFrom?: CollaborationFrom;
  reviewAsks?: ReviewAsks;
  offerOrganisationTemplates?: boolean;
  /** "Ask may read this space" (0039), its managers'; absent from archives made before v4: the install's default, on. */
  askReads?: boolean;
}

/**
 * Never its credential, which an admin sets again, nor its webhook secret: the importing install makes its
 * own.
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
  /** Images the page holds itself (a doc's dropped-in images), each a `blobs/` entry before this one. */
  images: string[];
  /** A template, and for whom (0035); absent from archives made before v3: an ordinary page. */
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
  /** An artifact's version: its asset map and what its save read from its HTML; absent from v1 and for any other kind. */
  artifact?: ArchiveArtifact | null;
}

/** One file an artifact's HTML names, by its path there. `withheld`: its bytes stayed behind (the manifest says why). */
interface ArchiveAsset {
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
   * The record in another product a link names by id (`[[fennec:deal/dl_…|Name]]`). Absent from archives
   * made before v4, and null for every other link. An import reads it again from the version's text.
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
   * A comment, a thread (with its comments) or a proposal (with its changes and review threads) left behind,
   * by its id (v3). A thread on a proposal left behind goes with it, and is not listed.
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
