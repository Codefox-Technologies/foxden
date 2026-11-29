import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Send } from "lucide-react";
import { eq } from "drizzle-orm";
import { EmptyState, PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { type DestinationConfig, forms } from "@/lib/db/schema";
import { getPairing } from "@/lib/destinations/pairing";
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
import { DestinationsAside } from "./DestinationsAside";
import { PAGE_WIDTH, PageBody } from "../page-frame";

export const metadata: Metadata = { title: "Destinations" };

export const dynamic = "force-dynamic";

const DELIVERY_LOG_LIMIT = 50;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Field-by-field, never a spread: `secretEnc` must not cross the RSC boundary
 * (Corsac's rule — never spread a row carrying an encrypted secret into the
 * client tree).
 */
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
      return { type: "fennec", mapping: config.mapping };
  }
}

function shapeFrequency(frequency: string): "immediate" | "hourly" | "daily" {
  return frequency === "hourly" || frequency === "daily" ? frequency : "immediate";
}

export default async function DestinationsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePageUser(`/forms/${id}/destinations`);
  const [form] = await db
    .select({ workingDefinition: forms.workingDefinition })
    .from(forms)
    .where(eq(forms.id, id))
    .limit(1);
  if (!form) notFound();

  const [rows, pairing] = await Promise.all([listDestinationsWithStats(id), getPairing("fennec")]);

  const definition = form.workingDefinition;
  const emailFields = definition.fields
    .filter((field) => field.type === "email")
    .map((field) => ({ id: field.id, label: field.label }));
  // Statements and sections carry no answers, so they are not mappable.
  const mappableFields = definition.fields
    .filter((field) => field.type !== "statement" && field.type !== "section")
    .map((field) => ({ key: field.key, label: field.label, type: field.type }));

  const views: DestinationView[] = rows.map(({ destination, delivered24h, failed24h }) => ({
    id: destination.id,
    type: destination.config.type,
    enabled: destination.enabled,
    disabledReason: destination.disabledReason,
    // frequency lives on the ROW, not in config — the edit form seeds from here.
    frequency: shapeFrequency(destination.frequency),
    delivered24h,
    failed24h,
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

  // ONE stable render position for AddDestination, whatever views.length is.
  // It holds the just-minted webhook secret in client state while SecretReveal
  // is open; rendering it inside the EmptyState action slot moved it to a
  // different tree position when the first destination's revalidation landed,
  // so React remounted it and the once-only secret dialog was destroyed.
  const addDestination = (
    <AddDestination
      emailFields={emailFields}
      mappableFields={mappableFields}
      fennecPaired={pairing !== null}
      create={createDestinationAction.bind(null, id)}
    />
  );

  const delivered = views.reduce((sum, view) => sum + view.delivered24h, 0);
  const failed = views.reduce((sum, view) => sum + view.failed24h, 0);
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
        <ScopeLine icon={<Icon name="send" />} scope="Last 24 hours">
          {`· ${plural(delivered, "delivery", "deliveries")} made, ${failed} failed`}
        </ScopeLine>
      </HeadBand>

      <PageBody
        asideTitle="Delivery at a glance"
        aside={<DestinationsAside views={views} logs={views.map((view) => logs.get(view.id)?.rows ?? [])} fennecPaired={pairing !== null} />}
      >
        <div className="grid min-w-0 gap-6">
          {views.length === 0 ? (
            <EmptyState fox="hop"
              icon={Send}
              title="No destinations yet"
              hint="Use Add destination to notify your team, reply to respondents, post to a webhook, or create Fennec leads."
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
                  log={log?.rows ?? []}
                  logCapped={log?.capped ?? false}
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
