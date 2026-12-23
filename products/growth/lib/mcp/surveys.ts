import { isNull } from "drizzle-orm";
import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { surveys } from "@/lib/db/schema";
import { turnOffSurveyLink } from "@/lib/feedback/link";
import { connectPampasSurvey, PAMPAS_SURVEY_COPY } from "@/lib/feedback/pampas-surveys";
import { turnOffSiteSurvey } from "@/lib/feedback/site-surveys";
import { liveSiteSurveys } from "@/lib/feedback/surveys";
import { ADD, answer, CHANGE, READ, refuse, type Tool } from "./kit";

/**
 * The surveys made here before Pampas took them over still ask until a person turns them off: nothing makes, changes
 * or sends one of those.
 */

const listSurveysTool: Tool = {
  def: {
    name: "list_surveys",
    title: "List surveys",
    description:
      "List the surveys, those connected from Pampas and those made here before: each one's survey_id, name and kind, whether its own link still takes answers " +
      "(turn_off_survey_link), the websites that still ask it (turn_off_site_survey), and a Pampas survey's question keys. A new one is a form " +
      "in Pampas (connect_pampas_survey). Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const db = getDb();
    const [rows, live] = await Promise.all([db.select().from(surveys).where(isNull(surveys.archivedAt)).orderBy(surveys.name), liveSiteSurveys(db)]);
    return answer({
      surveys: rows.map((s) => ({
        survey_id: s.id,
        name: s.name,
        kind: s.kind,
        link_on: s.kind !== "pampas" && s.linkOnAt !== null,
        on_websites: live.filter((v) => v.surveyId === s.id).map((v) => ({ site_survey_id: v.id, site_id: v.siteId, site: v.site })),
        ...(s.kind === "pampas" ? { questions: s.pampasQuestions.map((q) => ({ key: q.key, label: q.label })) } : {}),
      })),
    });
  },
};

const connectPampasSurveyTool: Tool = {
  def: {
    name: "connect_pampas_survey",
    title: "Connect a Pampas form as a survey",
    description:
      "Use a Pampas form as a longer survey: many questions, question types and logic, built in Pampas, with each response " +
      `coming back as an answer here, joined to a person only by ${HEAD.name}'s own email link or an address Pampas proved. ` +
      `Name it; then, in Pampas, add the ${HEAD.name} survey destination to the form and choose this one. Refused while Pampas is not linked.`,
    inputSchema: { type: "object", properties: { name: { type: "string", maxLength: 120, description: "Its name, which the Pampas destination's list shows; only your team sees it" } }, required: ["name"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const made = await connectPampasSurvey(getDb(), ctx.user, { name: args.name }, "tool");
    if (isRefused(made)) return refuse(made.error);
    return answer({ survey_id: made.id, name: made.name, kind: made.kind, key: made.linkKey, next: PAMPAS_SURVEY_COPY.finish(made.name) });
  },
};

const turnOffSurveyLinkTool: Tool = {
  def: {
    name: "turn_off_survey_link",
    title: "Turn off a survey's link",
    description: "Turn off a survey's own link (survey_id, from list_surveys): its page takes no more answers. Never waits for a person. It is not turned on again.",
    inputSchema: { type: "object", properties: { survey_id: { type: "string", description: "A survey_id from list_surveys" } }, required: ["survey_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await turnOffSurveyLink(getDb(), ctx.user, strArg(args.survey_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ survey_id: done.survey.id, link_on: false, changed: done.changed });
  },
};

const turnOffSiteSurveyTool: Tool = {
  def: {
    name: "turn_off_site_survey",
    title: "Stop a survey on a website",
    description: "Stop asking a survey on a website (site_survey_id, from list_surveys). Never waits for a person; its answers are kept. It is not turned on again.",
    inputSchema: { type: "object", properties: { site_survey_id: { type: "string", description: "A site_survey_id from list_surveys" } }, required: ["site_survey_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await turnOffSiteSurvey(getDb(), ctx.user, strArg(args.site_survey_id));
    if (isRefused(done)) return refuse(done.error);
    return answer({ site_survey_id: done.siteSurvey.id, on: false, changed: done.changed });
  },
};

export const surveyTools: readonly Tool[] = [listSurveysTool, connectPampasSurveyTool, turnOffSurveyLinkTool, turnOffSiteSurveyTool];
