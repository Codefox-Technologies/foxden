import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { toWireResult } from "@codefox/shared/mcp/server.ts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v3";
import { jsonContent } from "../tool-kit";

/**
 * The files a screen hands a person, and the two older uploads, over MCP (everything a screen does): each
 * list's CSV export, a quote's PDF, a Cape call's recording, a signed document from Corsac on a timeline, a
 * proposal's file and a partner's agreement; and uploading a proposal or an agreement. A file comes back as an
 * embedded resource the gateway keeps as a `foxden-file:` handle; a file goes in as base64 (the gateway turns a
 * handle into base64 for you). Every key's, with the same checks as the download links. The partner agreement's two
 * go with the partners module (`MODULE_TOOLS` in server.ts). Bound in `bindings/surfaces.ts`; faked in the tests.
 */

export const EXPORT_OBJECTS = ["leads", "contacts", "companies", "deals", "tasks", "partners", "partner_leads"] as const;

/** A file as the bindings hand it back. */
export interface ToolFile {
  bytes: Uint8Array;
  fileName: string;
  contentType: string;
}

export interface FilesLayer {
  exportRecords(input: { object: (typeof EXPORT_OBJECTS)[number]; filters?: Record<string, string> }): Promise<ToolFile>;
  downloadQuotePdf(input: { quoteId: string }): Promise<ToolFile>;
  getCallRecording(input: { callId: string }): Promise<ToolFile>;
  downloadSignedDocument(input: { activityId: string }): Promise<ToolFile>;
  downloadProposalFile(input: { proposalId: string }): Promise<ToolFile>;
  uploadProposal(input: {
    dealId: string;
    name: string;
    proposalDate?: string;
    status?: string;
    value?: string;
    notes?: string;
    fileName?: string;
    fileBase64?: string;
    contentType?: string;
  }): Promise<unknown>;
  downloadPartnerAgreement(input: { partnerId: string }): Promise<ToolFile>;
  uploadPartnerAgreement(input: { partnerId: string; fileName: string; fileBase64: string; contentType?: string }): Promise<unknown>;
}

const read = { readOnlyHint: true, openWorldHint: false } as const;
/** A read that fetches from another product (Cape, Corsac). */
const fetched = { readOnlyHint: true, openWorldHint: true } as const;
const upload = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

/** 20 MB, the uploads' cap, as base64. */
const MAX_UPLOAD_BASE64 = Math.ceil((20 * 1024 * 1024) / 3) * 4;
const fileBase64 = z.string().max(MAX_UPLOAD_BASE64).describe("The file's bytes, base64 (up to 20 MB); a foxden-file: handle works too");
const fileName = z.string().min(1).max(200).describe("The file's name, with its extension");
const contentType = z.string().max(200).optional().describe("Its media type, e.g. application/pdf; guessed as a plain file when left out");

const asFile = (file: ToolFile, extra: Record<string, unknown>) =>
  toWireResult(fileToolResult({ bytes: file.bytes, mimeType: file.contentType, fileName: file.fileName }, extra));

export function registerFileTools(server: McpServer, layer: FilesLayer): void {
  server.registerTool(
    "export_records",
    {
      title: "Export a list as CSV",
      annotations: read,
      description:
        "Export one list as a CSV file, exactly as its Export button does: object is leads, contacts, companies, deals, tasks, " +
        "partners or partner_leads, and filters are the list's own address parameters (q for the search, owner, status, " +
        "source, region, pipeline, stage, focus, people, archived, sort, dir, a custom field's cf.<key>, and the rest the " +
        "page puts in its address), so the file holds what that list shows. Up to 50,000 rows; filter first for more. The " +
        "file comes back attached.",
      inputSchema: {
        object: z.enum(EXPORT_OBJECTS).describe("Which list to export"),
        filters: z.record(z.string()).optional().describe("The list's address parameters, e.g. {\"status\": \"open\", \"owner\": \"usr_1\"}"),
      },
    },
    async (args) => asFile(await layer.exportRecords(args), { object: args.object }),
  );

  server.registerTool(
    "download_quote_pdf",
    {
      title: "Download a quote as a PDF",
      annotations: read,
      description:
        "Download a quote as the PDF its Download PDF button prints, in the seller's brand: the quote id from list_quotes or " +
        "get_quote. Refused, with the reason, when this server has no PDF renderer or the renderer cannot print it.",
      inputSchema: { quoteId: z.string().min(1).describe("Quote id (qte_…), from list_quotes") },
    },
    async (args) => asFile(await layer.downloadQuotePdf(args), { quoteId: args.quoteId }),
  );

  server.registerTool(
    "get_call_recording",
    {
      title: "Download a call's recording",
      annotations: fetched,
      description:
        "Download a Cape call's recording, as its play button streams it: the call id from list_recent_calls or get_call. " +
        "Fennec never stores the audio; it is fetched from Cape, which logs the read under your name. Not found for a call " +
        "with no recording (or one deleted in Cape).",
      inputSchema: { callId: z.string().min(1).describe("Call id, from list_recent_calls or get_call") },
    },
    async (args) => asFile(await layer.getCallRecording(args), { callId: args.callId }),
  );

  server.registerTool(
    "download_signed_document",
    {
      title: "Download a signed document",
      annotations: fetched,
      description:
        "Download the signed PDF behind a \"Signed\" entry on a timeline, as its link opens it: the entry's id (act_…) from " +
        "timeline or get_activity. The file is fetched from Corsac under its rules; when Corsac refuses, the answer says " +
        "where it opens in Corsac.",
      inputSchema: { activityId: z.string().min(1).describe("The timeline entry's id (act_…), from timeline") },
    },
    async (args) => asFile(await layer.downloadSignedDocument(args), { activityId: args.activityId }),
  );

  server.registerTool(
    "download_proposal_file",
    {
      title: "Download a proposal's file",
      annotations: read,
      description:
        "Download the file uploaded with a proposal on an opportunity, as its download link does: the proposal's id from " +
        "list_quotes (a row with a file and no lines is an uploaded proposal).",
      inputSchema: { proposalId: z.string().min(1).describe("The proposal's id, from list_quotes") },
    },
    async (args) => asFile(await layer.downloadProposalFile(args), { proposalId: args.proposalId }),
  );

  server.registerTool(
    "upload_proposal",
    {
      title: "Add a proposal to an opportunity",
      annotations: upload,
      description:
        "Add a proposal document to an opportunity, as its Proposals card's upload form does: a name, optionally a date " +
        "(YYYY-MM-DD), a status, a value (a decimal string in the opportunity's currency) and notes, and optionally the file " +
        "itself (base64, up to 20 MB). A proposal can be a record with no file. To build a priced quote instead, use " +
        "create_quote. Returns the proposal's id.",
      inputSchema: {
        dealId: z.string().min(1).describe("Deal id (dl_…), from list_deals"),
        name: z.string().min(1).max(200).describe("What the proposal is called"),
        proposalDate: z.string().max(10).optional().describe("Its date, YYYY-MM-DD"),
        status: z.string().max(40).optional().describe("Its status, as the form offers it"),
        value: z.string().max(40).optional().describe("Its value as a decimal string, e.g. \"12 500.00\""),
        notes: z.string().max(5000).optional().describe("Notes about it"),
        fileName: fileName.optional(),
        fileBase64: fileBase64.optional(),
        contentType,
      },
    },
    async (args) => jsonContent(await layer.uploadProposal(args)),
  );

  server.registerTool(
    "download_partner_agreement",
    {
      title: "Download a partner's agreement",
      annotations: read,
      description:
        "Download the agreement file uploaded on a partner, as the partner page's download link does: the partner's id from " +
        "list_partners. Not found when no file was uploaded (get_partner's hasAgreementFile).",
      inputSchema: { partnerId: z.string().min(1).describe("Partner id (prt_…), from list_partners") },
    },
    async (args) => asFile(await layer.downloadPartnerAgreement(args), { partnerId: args.partnerId }),
  );

  server.registerTool(
    "upload_partner_agreement",
    {
      title: "Upload a partner's agreement",
      annotations: upload,
      description:
        "Attach a partner's signed agreement file, as its page's upload form does, replacing the one on file: the file as " +
        "base64, up to 20 MB. remove_partner_agreement_file takes it off again.",
      inputSchema: {
        partnerId: z.string().min(1).describe("Partner id (prt_…), from list_partners"),
        fileName,
        fileBase64,
        contentType,
      },
    },
    async (args) => jsonContent(await layer.uploadPartnerAgreement(args)),
  );
}
