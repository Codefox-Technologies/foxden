import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Send } from "lucide-react";
import { eq } from "drizzle-orm";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand } from "@/packages/brand/react/Frame";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { type DestinationConfig, forms } from "@/lib/db/schema";
import { captchaPublic, formHasCaptcha } from "@/lib/anti-spam/captcha";
import { leadsState } from "@/lib/destinations/leads";
import { deliveryReason } from "@/lib/destinations/words";
import { mailConfigured } from "@/lib/email/transport";
import { LeadsOffer } from "../Leads";
import { setLeadsAction } from "../leads-actions";
import { getPairing } from "@/lib/destinations/pairing";
import { growthPeer, listGrowthForms } from "@/lib/destinations/growth";
import { listGrowthSurveys } from "@/lib/destinations/growth-survey";
import { sechuraPeer } from "@/lib/destinations/sechura";
import { listDeliveryLog, listDestinationsWithStats } from "@/lib/destinations/service";
import {
  createDestinationAction,
  deleteDestinationAction,
  replayDeliveryAction,
  rotateSecretAction,
  sendTestAction,
  setEnabledAction,
  updateDestinationAction,
} from "./actions";
import { AddDestination } from "./AddDestination";
import { DestinationCard } from "./DestinationCard";
import type { DeliveryLogRow } from "./DeliveryLog";
import type { DestinationConfigView, DestinationView } from "./DestinationDialog";
import { PAGE_WIDTH, PageBody } from "../page-frame";

export const metadata: Metadata = { title: "Destinations" };

export const dynamic = "force-dynamic";

const DELIVERY_LOG_LIMIT = 50;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Field by field, never a spread: `secretEnc` must not cross the RSC boundary. */
function shapeConfig(config: DestinationConfig): DestinationConfigView {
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
      return { type: "webhook", url: config.url, events: config.events, profile: config.profile };
    case "fennec":
      return { type: "fennec", mapping: config.mapping, onlyWhenAsked: config.onlyWhenAsked };
    case "growth":
      return { type: "growth", growthFormKey: config.growthFormKey, emailFieldId: config.emailFieldId, consentFieldId: config.consentFieldId, mapping: config.mapping };
    case "growth_survey":
      return { type: "growth_survey", growthSurveyKey: config.growthSurveyKey };
    // Never `connectedBy`: whose name the records are made in is not every reader's to see.
    case "sechura":
      return { type: "sechura", boardId: config.boardId, boardName: config.boardName, titleFieldKey: config.titleFieldKey, mapping: config.mapping };
  }
}

function shapeFrequency(frequency: string): "immediate" | "hourly" | "daily" {
  return frequency === "hourly" || frequency === "daily" ? frequency : "immediate";
}

export default async function DestinationsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePageUser(`/forms/${id}/destinations`);
  const [form] = await db
    .select({ workingDefinition: forms.workingDefinition, key: forms.key, settings: forms.settings })
    .from(forms)
    .where(eq(forms.id, id))
    .limit(1);
  if (!form) notFound();

  // Growth's forms are asked of Growth only while the link is on; off, the Growth choice is not drawn. A Growth form takes
  // one Pampas form's responses: only those not yet paired, or paired with this one, are offered.
  const [
    rows,
    pairing,
    listed,
    listedSurveys,
  ] = await Promise.all([
    listDestinationsWithStats(id),
    getPairing("fennec"),
    growthPeer() ? listGrowthForms() : Promise.resolve(null),
    growthPeer() ? listGrowthSurveys() : Promise.resolve(null),
  ]);
  const growth = listed ? listed.filter((f) => f.paired_with === null || f.paired_with === form.key) : null;
  // Growth's round B: its longer surveys, the same rule (one Pampas form each).
  const growthSurveys = listedSurveys ? listedSurveys.filter((s) => s.paired_with === null || s.paired_with === form.key) : null;

  const definition = form.workingDefinition;
  const emailFields = definition.fields
    .filter((field) => field.type === "email")
    .map((field) => ({ id: field.id, label: field.label }));
  // Statements and sections carry no answers, so they are not mappable.
  const mappableFields = definition.fields
    .filter((field) => field.type !== "statement" && field.type !== "section")
    .map((field) => ({ key: field.key, label: field.label, type: field.type }));

  const answerFields = definition.fields.filter((field) => field.type !== "statement" && field.type !== "section").map((field) => ({ id: field.id, label: field.label, type: field.type }));

  // An auto-reply that is on and cannot send says so, and what to do about it, instead of "On" over a log of nothing.
  const captcha = await captchaPublic();
  const repliesBlocked = !mailConfigured()
    ? "No mail service is set up on this server, so no reply goes out."
    : await formHasCaptcha(form.settings)
      ? undefined
      : `No reply goes out: this form has no captcha, and without one a robot could make it email strangers. ${captcha
        ? "Choose when to ask for one on the Share page, under Access."
        : "A manager adds the captcha's keys in Settings, then you choose when to ask for one on the Share page."} People who prove their email with a code get their reply already.`;

  const views: DestinationView[] = rows.map(({ destination, delivered24h, failed24h, notSent24h }) => ({
    id: destination.id,
    type: destination.config.type,
    enabled: destination.enabled,
    disabledReason: destination.disabledReason,
    // frequency lives on the ROW, not in config — the edit form seeds from here.
    frequency: shapeFrequency(destination.frequency),
    delivered24h,
    failed24h,
    notSent24h,
    blocked: destination.config.type === "auto_reply" ? repliesBlocked : undefined,
    config: shapeConfig(destination.config),
  }));

  const logs = new Map<string, { rows: DeliveryLogRow[]; capped: boolean }>();
  await Promise.all(
    views.map(async (view) => {
      const entries = await listDeliveryLog(id, view.id, DELIVERY_LOG_LIMIT);
      logs.set(view.id, {
        capped: entries.length === DELIVERY_LOG_LIMIT,
        rows: entries.map(({ delivery, attempts }) => ({
          id: delivery.id,
          event: delivery.event,
          status: delivery.status,
          attempts: delivery.attempts,
          lastStatusCode: delivery.lastStatusCode,
          lastError: delivery.lastError,
          reason: deliveryReason({ ...delivery, destinationType: view.type }),
          at: delivery.createdAt.toISOString(),
          // status code, duration, and error only — headers and bodies stay server-side.
          attemptRows: attempts.map((attempt) => ({
            id: attempt.id,
            statusCode: attempt.statusCode,
            durationMs: attempt.durationMs,
            error: attempt.error,
          })),
        })),
      });
    }),
  );

  // One stable render position, whatever views.length is: if AddDestination moved in the tree when the first
  // destination arrived, React would remount it and the once-only webhook secret it holds would be lost.
  const addDestination = (
    <AddDestination
      emailFields={emailFields}
      mappableFields={mappableFields}
      fennecPaired={pairing !== null}
      growth={growth}
      growthSurveys={growthSurveys}
      fields={answerFields}
      sechura={sechuraPeer() !== null}
      create={createDestinationAction.bind(null, id)}
    />
  );

  const on = views.filter((view) => view.enabled && !view.disabledReason).length;

  return (
    <>
      <HeadBand maxWidth={PAGE_WIDTH}>
        <PageHeader
          title="Destinations"
          description={views.length === 0
            ? "Where this form's responses are delivered. Nothing is delivered yet."
            : `Where this form's responses are delivered: ${plural(views.length, "destination")}, ${on} on.`}
          actions={addDestination}
        />
      </HeadBand>

      <PageBody>
        <div className="grid min-w-0 gap-6">
          {(await leadsState(id, definition)) === "offer" ? <LeadsOffer setLeads={setLeadsAction.bind(null, id)} /> : null}
          {views.length === 0 ? (
            <EmptyState fox="hop"
              icon={Send}
              title="No destinations yet"
              hint="Use Add destination to notify your team, reply to respondents, post to a webhook, or create leads in Customers."
            />
          ) : (
            views.map((view) => {
              const log = logs.get(view.id);
              return (
                <DestinationCard
                  key={view.id}
                  destination={view}
                  emailFields={emailFields}
                  mappableFields={mappableFields}
                  growthForms={growth ?? []}
                  growthSurveys={growthSurveys ?? []}
                  fields={answerFields}
                  log={log?.rows ?? []}
                  logCapped={log?.capped ?? false}
                  setLeads={setLeadsAction.bind(null, id)}
                  update={updateDestinationAction.bind(null, id, view.id)}
                  rotate={rotateSecretAction.bind(null, id, view.id)}
                  setEnabled={setEnabledAction.bind(null, id, view.id)}
                  remove={deleteDestinationAction.bind(null, id, view.id)}
                  sendTest={sendTestAction.bind(null, id, view.id)}
                  replay={replayDeliveryAction.bind(null, id)}
                />
              );
            })
          )}
        </div>
      </PageBody>
    </>
  );
}
