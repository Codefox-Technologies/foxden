import { asc, eq } from "drizzle-orm";
import { apiGate } from "@/lib/api/gate";
import { problem } from "@codefox/shared/http/problems";
import { db } from "@/lib/db/client";
import { type DestinationConfig, destinations, forms } from "@/lib/db/schema";

type Ctx = { params: Promise<{ id: string }> };

/** Host + path only: no scheme, no credentials, no query, no fragment. */
function hostAndPath(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`;
  } catch {
    return ""; // config URLs were validated at write — belt only
  }
}

/** Field by field, never a spread: `secretEnc` must never serialize, and the webhook URL is redacted to host + path. */
function redactConfig(config: DestinationConfig) {
  switch (config.type) {
    case "email_notify":
      return { type: "email_notify", to: config.to, subject: config.subject, replyToFieldId: config.replyToFieldId };
    case "auto_reply":
      return {
        type: "auto_reply",
        emailFieldId: config.emailFieldId,
        includeAnswers: config.includeAnswers,
        includeRightsLink: config.includeRightsLink,
      };
    case "webhook":
      return { type: "webhook", url: hostAndPath(config.url), events: config.events, profile: config.profile };
    case "fennec":
      return { type: "fennec", mapping: config.mapping, onlyWhenAsked: config.onlyWhenAsked };
    case "growth":
      return { type: "growth", growthFormKey: config.growthFormKey, emailFieldId: config.emailFieldId, consentFieldId: config.consentFieldId, mapping: config.mapping };
    case "growth_survey":
      return { type: "growth_survey", growthSurveyKey: config.growthSurveyKey };
  }
}

/** GET /api/v1/forms/{id}/destinations — type/enabled/frequency + redacted config. */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const gate = await apiGate(req, "read");
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const [form] = await db.select({ id: forms.id }).from(forms).where(eq(forms.id, id)).limit(1);
  if (!form) return problem(404, "Not found", "There is no form with that id", gate.headers);

  const rows = await db
    .select({
      id: destinations.id,
      type: destinations.type,
      enabled: destinations.enabled,
      frequency: destinations.frequency,
      config: destinations.config,
    })
    .from(destinations)
    .where(eq(destinations.formId, id))
    .orderBy(asc(destinations.createdAt), asc(destinations.id));
  return Response.json(
    { data: rows.map((row) => ({ ...row, config: redactConfig(row.config) })) },
    { headers: gate.headers },
  );
}
