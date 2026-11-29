import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { toWireResult } from "@codefox/shared/mcp/server.ts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { ToolInputError } from "../errors";
import { withUntrustedNote } from "../untrusted";

/**
 * The client record over MCP: documents with their versions and sends, and decisions. Every
 * key's, like the cards on the company and deal pages; the confidential
 * setting is enforced by the service the binding calls, never here. Hidden
 * with the documents module (`MODULE_TOOLS` in server.ts). Bound in
 * `runtime.ts`; faked in the tests.
 *
 * The names and parameters are a contract with agents already coded against
 * them (`packages/shared/src/mcp/contract.ts`): add optional parameters, never
 * rename or drop one.
 */

const AUDIENCES = ["internal", "client"] as const;
const STATUSES = ["draft", "approved", "sent", "received", "retired"] as const;
const CHANNELS = ["email", "data_room", "messaging", "in_person", "other"] as const;
const SCOPES = ["deal", "company", "global"] as const;

/** A 25 MB file as base64: four characters for every three bytes. */
export const MAX_FILE_BASE64_CHARS = Math.ceil((25 * 1024 * 1024) / 3) * 4;
/** Text given inline: 25 MB of it at most, the same as a file. */
const MAX_TEXT_CHARS = 25 * 1024 * 1024;

/**
 * A file sent as base64 inside a tool call, as bytes. A data URL
 * prefix and line breaks are forgiven, and base64url's two letters read as
 * base64's; anything else that is not base64 is refused rather than decoded
 * into whatever Buffer makes of it. Used by the binding in `runtime.ts`.
 */
export function decodeFileBase64(fileBase64: string | undefined): Buffer | undefined {
  if (fileBase64 === undefined) return undefined;
  const clean = fileBase64.replace(/^data:[^,]*;base64,/, "").replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) {
    throw new ToolInputError("fileBase64 is not base64: send the file's bytes base64-encoded, or send text instead.");
  }
  return Buffer.from(clean, "base64");
}

export interface ClientRecordLayer {
  listDocuments(input: {
    companyId?: string;
    dealId?: string;
    kind?: string;
    audience?: (typeof AUDIENCES)[number];
    status?: (typeof STATUSES)[number];
    confidential?: boolean;
    updatedSince?: string;
    includeRetired?: boolean;
    limit?: number;
    offset?: number;
  }): Promise<unknown>;
  getDocument(input: { id: string; version?: number; versionId?: string; offset?: number; limit?: number }): Promise<unknown>;
  /** One version's file, as the signed-in download serves it; the bytes only when they fit inline. */
  downloadDocument(input: { versionId: string }): Promise<{ fileName: string; contentType: string; bytes?: Buffer; size: number; url: string }>;
  addDocument(input: {
    companyId: string;
    dealId?: string;
    kind?: string;
    title: string;
    audience?: (typeof AUDIENCES)[number];
    confidential?: boolean;
    status?: (typeof STATUSES)[number];
    text?: string;
    fileBase64?: string;
    fileName?: string;
    contentType?: string;
    note?: string;
    source?: string;
  }): Promise<unknown>;
  addDocumentVersion(input: {
    documentId: string;
    text?: string;
    fileBase64?: string;
    fileName?: string;
    contentType?: string;
    note?: string;
  }): Promise<unknown>;
  setDocumentStatus(input: { documentId: string; status: (typeof STATUSES)[number]; versionId?: string }): Promise<unknown>;
  markDocumentSent(input: {
    versionId: string;
    channel: (typeof CHANNELS)[number];
    contactId?: string;
    email?: string;
    sentAt?: string;
  }): Promise<unknown>;
  updateDocument(input: {
    documentId: string;
    title?: string;
    kind?: string;
    audience?: (typeof AUDIENCES)[number];
    confidential?: boolean;
    dealId?: string | null;
    source?: string;
  }): Promise<unknown>;
  recordDecision(input: {
    topics?: string[];
    decision: string;
    decidedBy: string;
    companyId?: string;
    dealId?: string;
    scope?: (typeof SCOPES)[number];
    reason?: string;
    decidedAt?: string;
    source?: string;
    supersedes?: string[];
  }): Promise<unknown>;
  listDecisions(input: {
    companyId?: string;
    dealId?: string;
    scope?: (typeof SCOPES)[number];
    topic?: string;
    includeSuperseded?: boolean;
    limit?: number;
    offset?: number;
  }): Promise<unknown>;
  /** An admin's: queue the documents that may move into Library's client spaces, and say where the move stands. */
  moveDocumentsToLibrary(): Promise<unknown>;
}

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });
const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const read = { readOnlyHint: true, openWorldHint: false } as const;

const companyId = z.string().max(80).describe("Company id (cmp_...), from list_companies or search_records");
const dealId = z.string().max(80).describe("Deal id (dl_...), from list_deals or search_records");
const documentId = z.string().max(80).describe("Document id (dcm_...), from list_documents");
const versionId = z.string().max(80).describe("Version id (dcv_...), from list_documents' latestVersion.id or get_document's versionId");
const fileBase64 = z
  .string()
  .max(MAX_FILE_BASE64_CHARS)
  .describe("The file's bytes, base64-encoded, up to 25 MB of file. Its type is read from the bytes, never the name; its text is extracted on arrival (PDF, DOCX, plain text, Markdown, CSV, JSON, HTML)");
const text = z
  .string()
  .max(MAX_TEXT_CHARS)
  .describe("The document's text, Markdown or plain, kept exactly as given. Send this, fileBase64, or both: with both the file is kept and this is the version's text instead of what the file holds");
const fileName = z.string().max(255).describe("The file's name, for display and the download only, e.g. audit.pdf; with text, notes.md");
const contentType = z.string().max(200).describe("What the sender says the file is. Only a hint for text; a file's type is read from its bytes");
const note = z.string().max(2000).describe("What changed or why, shown beside the version");

export function registerClientRecordTools(server: McpServer, layer: ClientRecordLayer, opts: { admin: boolean }): void {
  server.registerTool(
    "list_documents",
    {
      title: "List a client's documents",
      annotations: read,
      description:
        "List the documents on a company (its deals' included) or on one deal, most recently changed first: id, kind (a " +
        "document_kind from list_picklists), kindInferred (the kind was guessed from the file, not chosen), title, audience " +
        "(internal: ours only; client: may be shown to the client), confidential (internal material never to be quoted to the " +
        "client), status (draft, approved, sent, received, retired), latestVersion (its id, number, type, size, sha256, " +
        "textChars, credentialFindings when the arrival scan found anything shaped like a credential, who made it and when), " +
        "approvedVersionId and approvedVersion (the version a person last approved, its id and number) and sendCount. Never " +
        "the text: read that with get_document, e.g. { id, version: approvedVersion } for what was approved. " +
        "Name companyId or dealId. Retired documents only with includeRetired. Returns { rows, total }; page with limit and offset.",
      inputSchema: {
        companyId: companyId.optional(),
        dealId: dealId.optional(),
        kind: z.string().max(60).optional().describe("Only this kind, from list_picklists document_kind"),
        audience: z.enum(AUDIENCES).optional().describe("internal or client"),
        status: z.enum(STATUSES).optional().describe("Only this status"),
        confidential: z.boolean().optional().describe("true for only the confidential ones, false for only the rest"),
        updatedSince: z.string().datetime({ offset: true }).optional().describe("Only documents changed at or after this ISO time"),
        includeRetired: z.boolean().optional().describe("Include retired documents (default false)"),
        limit: z.number().int().min(1).max(200).optional().describe("Default 50"),
        offset: z.number().int().min(0).optional().describe("Default 0"),
      },
    },
    async (args) => withUntrustedNote(json(await layer.listDocuments(args))),
  );

  server.registerTool(
    "get_document",
    {
      title: "Read a document's text",
      annotations: read,
      description:
        "Read one version of a document (the latest unless version or versionId names one) a window at a time: text is at most limit " +
        "characters from offset, totalChars is the whole text's length, and more says whether anything is left (nextOffset is " +
        "where the next window starts). A long document is stored in full, so read it to its end by raising offset until more " +
        "is false. Also returns the version's sha256, contentType and the document's kind, audience, confidential and status. " +
        "A file with no text layer (an image, a scanned PDF) has totalChars 0.",
      inputSchema: {
        id: documentId,
        version: z.number().int().min(1).optional().describe("The version number; default the latest"),
        versionId: versionId.optional().describe("The version by its id instead of its number, e.g. approvedVersionId from list_documents"),
        offset: z.number().int().min(0).optional().describe("Characters to skip; default 0"),
        limit: z.number().int().min(1).max(60_000).optional().describe("Characters to return; default 20000, at most 60000"),
      },
    },
    async (args) => withUntrustedNote(json(await layer.getDocument(args))),
  );

  server.registerTool(
    "download_document",
    {
      title: "Download a document's file",
      annotations: read,
      description:
        "Download one version of a document as a file you can open: the bytes as uploaded (a PDF, a spreadsheet, an image), " +
        "or the version's text as a .md or .txt file when it was saved as text. Up to 10 MB comes back attached to the " +
        "result; a larger file comes back as a link only. The result also gives the link a signed-in person opens. Same " +
        "rules as the download on the document card: a confidential document you may not see is refused, and a version " +
        "whose arrival scan found a credential is a manager's to download. get_document reads the text instead.",
      inputSchema: { versionId },
    },
    async ({ versionId: id }) => {
      const file = await layer.downloadDocument({ versionId: id });
      return toWireResult(
        fileToolResult(
          { bytes: file.bytes, size: file.size, mimeType: file.contentType, fileName: file.fileName, url: file.url },
          { versionId: id },
        ),
      );
    },
  );

  server.registerTool(
    "add_document",
    {
      title: "Add a document to a client's record",
      annotations: write,
      description:
        "Save a document on a company, and on one of its deals when it is about one: its text (Markdown or plain, kept as " +
        "given) or a file as base64 (up to 25 MB; its text is extracted, up to ten million characters, with textTruncated " +
        "saying when it was cut), or both, when the file is kept and the text given is the version's text (a rendered page " +
        "and the data it was made from). A version's sha256 is over the file's bytes when there is a file, else over the " +
        "text as given. The same content on the same company and deal again returns the document already saved with " +
        "unchanged true, so a retry after a timeout never saves twice. kind is a document_kind from list_picklists; leave " +
        "it out and it is guessed from the title, file name, type and opening text (other when nothing fits), and the result " +
        "says kindInferred. audience defaults to internal, status to draft. A profile (kind profile) is the company's one " +
        "living profile: add versions to it rather than a second one. A best-effort scan looks for passwords, keys and " +
        "tokens: what it finds is replaced by a marker in the stored text, the document is made confidential and internal, " +
        "the result's protected says why, and only a manager can download that version's file; it can miss a credential in " +
        "a shape it does not know. A file that cannot be read in time or memory is kept with no text and an extractionNote. " +
        "Approving at creation (status approved) writes a timeline entry. Returns { id, versionId, version } and what was decided.",
      inputSchema: {
        companyId,
        dealId: dealId.optional().describe("The deal it is about, when it is about one: a deal of this company, from list_deals"),
        kind: z.string().max(60).optional().describe("A document_kind from list_picklists; leave it out to have it guessed"),
        title: z.string().min(1).max(200).describe("What people will call it, e.g. \"Security audit, October\""),
        audience: z.enum(AUDIENCES).optional().describe("internal (default) or client (may be shown to the client)"),
        confidential: z.boolean().optional().describe("true for internal material that must never be quoted to the client (default false)"),
        status: z.enum(STATUSES).optional().describe("Default draft; received for something the client gave us"),
        text: text.optional(),
        fileBase64: fileBase64.optional(),
        fileName: fileName.optional(),
        contentType: contentType.optional(),
        note: note.optional(),
        source: z.string().max(1000).optional().describe("Where it came from: a link or a citation"),
      },
    },
    async (args) => json(await layer.addDocument(args)),
  );

  server.registerTool(
    "add_document_version",
    {
      title: "Add a version of a document",
      annotations: write,
      description:
        "Save a new version of a document: its text, a file as base64, or both, the same as add_document. Content the " +
        "latest version already holds (the same sha256) writes nothing and returns that version with unchanged true. " +
        "Versions are numbered in order and never replaced. An approved or sent document goes back to draft, since what was " +
        "approved or sent was the earlier version (approvedVersionId still names it). The best-effort credential scan acts " +
        "as on add_document. Returns { versionId, version } and the document's status.",
      inputSchema: {
        documentId,
        text: text.optional(),
        fileBase64: fileBase64.optional(),
        fileName: fileName.optional(),
        contentType: contentType.optional(),
        note: note.optional(),
      },
    },
    async (args) => json(await layer.addDocumentVersion(args)),
  );

  server.registerTool(
    "set_document_status",
    {
      title: "Set a document's status",
      annotations: write,
      description:
        "Set a document's status: draft, approved, sent, received or retired. Approving names a version (versionId, default " +
        "the latest), sets approvedVersionId and writes one timeline entry naming it, on the deal when the document has one, " +
        "else the company; approving the version already approved writes nothing. Setting sent records no send: " +
        "mark_document_sent does, with who it went to. Retired documents leave list_documents unless includeRetired. Returns " +
        "{ id, status, approvedVersionId }.",
      inputSchema: {
        documentId,
        status: z.enum(STATUSES).describe("The new status"),
        versionId: versionId.optional().describe("Which version is approved or sent, from list_documents or get_document; default the latest"),
      },
    },
    async (args) => json(await layer.setDocumentStatus(args)),
  );

  server.registerTool(
    "mark_document_sent",
    {
      title: "Record that a document was sent",
      annotations: write,
      description:
        "Record that one version of a document went to somebody, after it has gone: a contact (contactId) or an address " +
        "(email, linked to the contact who has it), by email, data_room, messaging, in_person or other. Writes the send and one " +
        "timeline entry on the deal, else the company, and moves a draft or approved document to sent. This records a send; " +
        "it sends nothing. Returns { sendId, activityId }.",
      inputSchema: {
        versionId,
        channel: z.enum(CHANNELS).describe("How it went: email, data_room, messaging, in_person or other"),
        contactId: z.string().max(80).optional().describe("Contact id (cnt_...) it went to, from list_contacts or get_deal; send this or email"),
        email: z.string().max(320).optional().describe("The address it went to; send this or contactId"),
        sentAt: z.string().datetime({ offset: true }).optional().describe("When it went, ISO; default now. Never in the future"),
      },
    },
    async (args) => json(await layer.markDocumentSent(args)),
  );

  server.registerTool(
    "update_document",
    {
      title: "Change what a document is",
      annotations: write,
      description:
        "Change a document's title, kind (a document_kind from list_picklists; naming one settles a guessed kind), audience, " +
        "confidential mark, deal (dealId null takes it off its deal) or source, not its content (add_document_version does " +
        "that). A document whose latest version holds credential-shaped text cannot be given the client audience. Returns " +
        "the document's id, kind, title, audience, confidential and dealId.",
      inputSchema: {
        documentId,
        title: z.string().min(1).max(200).optional(),
        kind: z.string().max(60).optional().describe("A document_kind from list_picklists"),
        audience: z.enum(AUDIENCES).optional().describe("internal or client"),
        confidential: z.boolean().optional(),
        dealId: dealId.nullable().optional().describe("Move it to this deal of its company, from list_deals; null takes it off its deal"),
        source: z.string().max(1000).optional().describe("Where it came from: a link or a citation"),
      },
    },
    async (args) => json(await layer.updateDocument(args)),
  );

  server.registerTool(
    "record_decision",
    {
      title: "Record a decision a person made",
      annotations: write,
      description:
        "Record what a person decided that no fact settles (a price, the team, what never to say), in their words, on a deal " +
        "or a company. decidedBy is that person: a member's user id (list_users), name or sign-in address, or the name of " +
        "someone outside the workspace; an agent identity is refused, since only a person decides (an agent records on their " +
        "behalf). topics are decision_topic keys from list_picklists (default other). scope is deal (default with dealId), " +
        "company (default without) or global (every client). A later decision on a topic replaces the earlier one on the same " +
        "deal, company or globally, which is kept; on a topic whose role is cumulative (list_picklists shows it) every decision stands, " +
        "and supersedes names decisions to replace on any topic. Returns { id, superseded: [ids] }.",
      inputSchema: {
        topics: z.array(z.string().max(60)).max(10).optional().describe("decision_topic keys from list_picklists; default [\"other\"]"),
        decision: z.string().min(1).max(4000).describe("The decision, in the words it was made in"),
        decidedBy: z.string().min(1).max(200).describe("Who decided: a member's user id, name or address, or an outsider's name"),
        companyId: companyId.optional().describe("The company it is about, from list_companies; send this or dealId"),
        dealId: dealId.optional().describe("The deal it is about, from list_deals; send this or companyId"),
        scope: z.enum(SCOPES).optional().describe("deal, company or global (every client); default deal with a dealId, else company"),
        reason: z.string().max(4000).optional().describe("Why, when they said"),
        decidedAt: z.string().datetime({ offset: true }).optional().describe("When it was decided, ISO; default now"),
        source: z.string().max(1000).optional().describe("Where it was said: a link, a call and line, a document version"),
        supersedes: z.array(z.string().max(80)).max(20).optional().describe("Current decisions (dcn_...) on this record and scope that this one replaces, whatever their topics"),
      },
    },
    async (args) => json(await layer.recordDecision(args)),
  );

  server.registerTool(
    "list_decisions",
    {
      title: "List the decisions that apply",
      annotations: read,
      description:
        "List the decisions that apply to a deal or a company, newest first: a deal's own, its company's and the global ones " +
        "(every client's); a company's own, its deals' and the global ones; with neither and scope global, the global ones " +
        "alone. Each row: id, companyId, dealId, scope, topics, decision, reason, decidedBy (the person's name; " +
        "decidedByUserId when a member), decidedAt, source, recordedBy (who recorded it), supersededBy, supersededAt and " +
        "createdAt. A decision with supersededAt is no longer in force: replaced (supersededBy names by what) or retired " +
        "with its deleted deal; those only with includeSuperseded. Returns { rows, total }; page with limit and offset.",
      inputSchema: {
        companyId: companyId.optional(),
        dealId: dealId.optional(),
        scope: z.enum(SCOPES).optional().describe("Only this scope"),
        topic: z.string().max(60).optional().describe("Only decisions on this topic"),
        includeSuperseded: z.boolean().optional().describe("Include decisions no longer in force (default false)"),
        limit: z.number().int().min(1).max(500).optional().describe("Default 100"),
        offset: z.number().int().min(0).optional().describe("Default 0"),
      },
    },
    async (args) => json(await layer.listDecisions(args)),
  );

  // An admin's, like the button beside the setting on Settings (phase 2).
  if (!opts.admin) return;
  server.registerTool(
    "move_documents_to_library",
    {
      title: "Move the client documents into Vulpes Library",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description:
        "Move every document that may leave Fennec into its company's client space in Vulpes Library, each with all its versions, " +
        "oldest first, keeping their times and authors. Managers only, while client_documents_in is library (list_settings). " +
        "A confidential document moves too, marked confidential there; while confidential_documents_visible_to is managers, " +
        "Vulpes takes it only into a client space nobody but its managers reads, and refuses it (space_too_wide) until a " +
        "manager narrows the space. Kept here: documents a version of which held what looks like a credential, and retired " +
        "ones. Each document moves on its own in the background, so this returns at once, and calling it again moves " +
        "nothing twice and reports progress: { queued, waiting, moved, refused, keptInFennec: { retired, credentialFound }, " +
        "refusals }. A refused document (a version whose bytes no longer match their hash, say) stops and is listed with " +
        "Vulpes' reason; one refused for its space (space_too_wide, space_unavailable) is tried again by the next call, " +
        "once the space is fixed in Vulpes. A moved document reads here as before, with movedTo naming its Vulpes page " +
        "on list_documents, and is changed there.",
      inputSchema: {},
    },
    async () => json(await layer.moveDocumentsToLibrary()),
  );
}
