import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import type { StaffUser } from "@/lib/auth/types";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { knowledgeIdInputSchema, knowledgeImportToolInputSchema, knowledgeVersionDownloadToolInputSchema, knowledgePassageSearchInputSchema, knowledgePublishToolInputSchema, knowledgeWithdrawToolInputSchema } from "@/lib/http/knowledge";
import { getKnowledgeVersionOriginal, importKnowledge, publishKnowledge, withdrawKnowledge } from "@/lib/knowledge/service";
import { searchKnowledgePassages } from "@/lib/knowledge/retrieval";
import { failure, readAnnotations, run as read, writeAnnotations, type ToolRegistrar } from "./shared";

// The knowledge base's writes over MCP: importing a version, publishing one, withdrawing
// one — and the one read the read tools stop short of, a version's stored original.
//
// Every write calls `lib/knowledge/service.ts`, so the administrator check, the inbox grant, the source's
// revision check, the "name the version you are superseding" rule, the knowledge_events row and the inbox's
// knowledge revision bump happen once, where the HTTP route and the Settings screen also go through.
//
// A version's original bytes: `get_knowledge_version_original` reports them by length, media type, filename and
// path, and `download_knowledge_original` hands the file over as an embedded resource, as the Knowledge screen's
// download does. The gateway keeps an embedded file as one of the person's files and answers with its handle, so the
// bytes need not pass through the model's context; the extracted text it can read is in `get_knowledge_version`.

export function registerKnowledgeTools(server: ToolRegistrar, db: Database, actor: StaffUser): void {
  server.registerTool("import_knowledge", {
    description: "Import a knowledge document into one inbox as a new draft version: a UTF-8 .txt or .md file, or a text-based PDF, as base64 `content` with its `filename` and `mediaType`. Omit `sourceId` to start a new source; supply it with the `expectedRevision` you last read to add a version to an existing one. The file is extracted and chunked on the way in, and nothing is answerable from it until knowledge.publish. At most 5 MiB, though the MCP transport's own 4 MiB body cap, base64 included, bites first. Only people who can manage Culpeo, while active, with access to the inbox.",
    inputSchema: knowledgeImportToolInputSchema,
    // Not idempotent: without a `sourceId` every call starts another source, and there is no request ID to
    // deduplicate on. With one, `expectedRevision` is what stops a second call landing — a repeat is refused with
    // `knowledge_changed` rather than quietly adding a third version.
    annotations: writeAnnotations(),
  }, async ({ content, ...input }) => read(() => importKnowledge(db, actor, { ...input, bytes: Buffer.from(content, "base64") })));

  server.registerTool("publish_knowledge", {
    description: "Publish one draft knowledge version, so the agent may answer from it: supply the source's `expectedRevision` last read, the `effectiveFrom` timestamp, an `effectiveUntil` or null, and `supersedesVersionId` (the version currently published for this source, named explicitly, or null when none is). The named version becomes superseded and stops being answerable; its text stays readable in the source's history. Only people who can manage Culpeo, while active, with access to the inbox.",
    inputSchema: knowledgePublishToolInputSchema,
    annotations: writeAnnotations({ idempotent: true }),
  }, async ({ id, ...input }) => read(() => publishKnowledge(db, actor, { versionId: id, ...input })));

  server.registerTool("withdraw_knowledge", {
    description: "Withdraw one knowledge version so nothing can be answered from it again. Supply the source's `expectedRevision` last read. A published version stops being effective at once; a draft is withdrawn before it was ever used; a superseded version cannot be withdrawn. Nothing puts a withdrawn version back: the way to make this content answerable again is to import it as a new version and publish that. Only people who can manage Culpeo, while active, with access to the inbox.",
    inputSchema: knowledgeWithdrawToolInputSchema,
    annotations: writeAnnotations({ destructive: true, idempotent: true }),
  }, async ({ id, expectedRevision }) => read(() => withdrawKnowledge(db, actor, { versionId: id, expectedRevision })));

  server.registerTool("search_knowledge_passages", {
    description: "Search the extracted passages of this instance's knowledge, across the sources the operator can see: what a retrieval actually matches on, with each passage's source and version. Distinct from knowledge.search, which answers as the agent is answered: up to 6 currently effective chunks for one inbox and one audience. Use this to see why something was or was not found. Visible to staff, scoped to their inboxes.",
    inputSchema: knowledgePassageSearchInputSchema,
    annotations: readAnnotations,
  }, async (input) => read(() => searchKnowledgePassages(db, actor, input)));

  server.registerTool("get_knowledge_version_original", {
    description: "Confirm one visible knowledge version's stored original can be read, and get its filename, media type, byte length and the HTTP path the bytes are served from. The bytes are never returned; the version's extracted text is in knowledge.version.get. Visible to staff with access to the source's inbox.",
    inputSchema: knowledgeIdInputSchema,
    annotations: readAnnotations,
  }, async ({ id }) => read(async () => {
    const { original, mediaType, filename } = await getKnowledgeVersionOriginal(db, actor, id);
    return { versionId: id, filename, mediaType, byteLength: original.byteLength, path: `/api/knowledge/versions/${id}/original` };
  }));

  server.registerTool("download_knowledge_original", {
    description: "Get one visible knowledge version's stored original, the file as it was imported (a .txt, .md or PDF), as an embedded resource with its filename, media type and size, as the Knowledge screen's download does. Use get_knowledge_version for its extracted text instead. Visible to staff with access to the source's inbox.",
    inputSchema: knowledgeVersionDownloadToolInputSchema,
    annotations: readAnnotations,
  }, async ({ id }) => {
    try {
      const { original, mediaType, filename } = await getKnowledgeVersionOriginal(db, actor, id);
      return fileToolResult(
        { bytes: new Uint8Array(original), mimeType: mediaType, fileName: filename, url: `${config().BASE_URL}/api/knowledge/versions/${id}/original` },
        { versionId: id },
      );
    } catch (error) {
      return failure(error);
    }
  });
}
