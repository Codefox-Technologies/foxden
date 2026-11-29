import { getAiPolicy, getAiRun, listAiRuns } from "@/lib/ai/service";
import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import { getCulpeoOverview, overviewInputSchema } from "@/lib/domain/overview";
import { getConversation, getWorkspace, listConversations, listTags } from "@/lib/domain/staff";
import { getEmbedSettings } from "@/lib/embed/settings";
import { aiPolicyPathSchema, aiRunGetInputSchema, aiRunsListInputSchema } from "@/lib/http/assistance";
import { embedPathSchema } from "@/lib/http/embed";
import { knowledgeListInputSchema, knowledgeSearchInputSchema, knowledgeSourceInputSchema, knowledgeVersionInputSchema } from "@/lib/http/knowledge";
import { conversationGetInputSchema, conversationListInputSchema, emptyInputSchema, tagListInputSchema } from "@/lib/http/schemas";
import { retrieveKnowledge } from "@/lib/knowledge/retrieval";
import { readAnnotations, run as read, runOutside, type ToolRegistrar } from "./shared";
import { getKnowledgeSource, getKnowledgeVersion, listKnowledge } from "@/lib/knowledge/service";


export function registerReadTools(server: ToolRegistrar, db: Database, actor: StaffUser): void {
  server.registerTool("get_workspace", {
    description: "Get the current operator and the inboxes and colleagues visible to them.",
    inputSchema: emptyInputSchema,
    annotations: readAnnotations,
  }, async () => read(() => getWorkspace(db, actor)));

  server.registerTool("get_overview", {
    description: "Get the Overview screen's figures for the inboxes visible to the current operator: the queue as it stands now (open, unassigned, awaiting a first reply, and the age of the oldest wait), the period's opened against resolved with median time to first reply and to resolution, fourteen days of opened against resolved, the mix of channels conversations arrived by, the busiest teammates, and the agent's own work. `period` selects the window ('today', 'week' or 'month'); `inboxId` narrows to one channel inside what the operator may already see, so an inbox they were not granted matches nothing rather than being refused. Visible to staff.",
    inputSchema: overviewInputSchema,
    annotations: readAnnotations,
  }, async (input) => read(() => getCulpeoOverview(db, actor, input)));

  server.registerTool("list_conversations", {
    description: "List up to 50 conversations visible to the current operator, each with its `tags`; `tag` narrows to conversations carrying one tag.",
    inputSchema: conversationListInputSchema,
    annotations: readAnnotations,
  }, async (input) => runOutside(() => listConversations(db, actor, input)));

  server.registerTool("list_tags", {
    description: "List the tags in use on conversations visible to the current operator, most used first, each with how many conversations carry it (at most 200). `inboxId` narrows to one inbox. Pass a tag to list_conversations as `tag` to see those conversations.",
    inputSchema: tagListInputSchema,
    annotations: readAnnotations,
  }, async (input) => read(() => listTags(db, actor, input)));

  server.registerTool("get_conversation", {
    description: "Get one visible conversation and up to 100 messages, with optional older-message pagination.",
    inputSchema: conversationGetInputSchema,
    annotations: readAnnotations,
  }, async ({ id, before }) => runOutside(() => getConversation(db, actor, id, before)));

  server.registerTool("list_knowledge", {
    description: "List up to 50 knowledge sources visible to the current operator, including latest and published version metadata.",
    inputSchema: knowledgeListInputSchema,
    annotations: readAnnotations,
  }, async (input) => read(() => listKnowledge(db, actor, input)));

  server.registerTool("get_knowledge_source", {
    description: "Get one visible knowledge source and up to 20 versions, including historical drafts and withdrawn or superseded versions.",
    inputSchema: knowledgeSourceInputSchema,
    annotations: readAnnotations,
  }, async ({ id, beforeVersion }) => read(() => getKnowledgeSource(db, actor, id, beforeVersion)));

  server.registerTool("get_knowledge_version", {
    description: "Get metadata and up to 10 extracted chunks for one visible knowledge version, including historical versions.",
    inputSchema: knowledgeVersionInputSchema,
    annotations: readAnnotations,
  }, async ({ id, offset }) => read(() => getKnowledgeVersion(db, actor, { versionId: id, offset })));

  server.registerTool("search_knowledge", {
    description: "Search up to 6 currently effective published chunks for one visible inbox and the selected external or internal audience.",
    inputSchema: knowledgeSearchInputSchema,
    annotations: readAnnotations,
  }, async (input) => read(() => retrieveKnowledge(db, actor, input)));

  server.registerTool("get_ai_policy", {
    description: "Get the assistance policy and today's reserved request count for one visible inbox without changing its default state.",
    inputSchema: aiPolicyPathSchema,
    annotations: readAnnotations,
  }, async ({ id }) => read(() => getAiPolicy(db, actor, id)));

  server.registerTool("get_embed_settings", {
    description: "Get the website widget settings for one visible inbox: allowed origins, copy, appearance, the install snippet and the preview path.",
    inputSchema: embedPathSchema,
    annotations: readAnnotations,
  }, async ({ id }) => read(() => getEmbedSettings(db, actor, id)));

  server.registerTool("list_ai_runs", {
    description: "List the 20 most recent assistance runs for one visible conversation.",
    inputSchema: aiRunsListInputSchema,
    annotations: readAnnotations,
  }, async ({ id }) => runOutside(() => listAiRuns(db, actor, id)));

  server.registerTool("get_ai_run", {
    description: "Get one visible assistance run with current usability, staff attribution, evidence references and state.",
    inputSchema: aiRunGetInputSchema,
    annotations: readAnnotations,
  }, async ({ id }) => runOutside(() => getAiRun(db, actor, id)));
}
