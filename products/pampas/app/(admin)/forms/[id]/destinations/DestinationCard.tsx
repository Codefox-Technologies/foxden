"use client";

import { useState, useTransition } from "react";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Button, Card, Chip, type ChipTone } from "@/packages/brand/react/controls";
import { KeyFacts } from "@/packages/brand/react/Frame";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import { RowActions } from "@/packages/brand/react/RowActions";
import { DeliveryLog, type DeliveryLogRow } from "./DeliveryLog";
import {
  DestinationDialog,
  privateAddress,
  TYPE_LABELS,
  type DestinationInput,
  type DestinationView,
  type FieldOption,
  type GrowthFormOption,
  type GrowthSurveyOption,
  type EmailFieldOption,
  type MappableField,
} from "./DestinationDialog";
import { SecretReveal } from "./SecretReveal";
import { EveryResponseALead } from "../Leads";
import { humanError } from "@/lib/destinations/words";

function summary(destination: DestinationView, emailFields: EmailFieldOption[]): string {
  const config = destination.config;
  switch (config.type) {
    case "email_notify": {
      const freq = destination.frequency === "immediate" ? "Each response" : `An ${destination.frequency} digest`;
      return `${freq} to ${config.to.join(", ")}`;
    }
    case "auto_reply": {
      const field = emailFields.find((f) => f.id === config.emailFieldId);
      const extras = [
        config.includeAnswers ? "the answers" : null,
        config.includeRightsLink ? "the rights link" : null,
      ].filter(Boolean);
      return `To the address in "${field?.label ?? "a removed field"}"${extras.length > 0 ? `, with ${extras.join(" and ")}` : ""}`;
    }
    case "webhook":
      return `${config.url} · ${config.events.length} event${config.events.length === 1 ? "" : "s"}`;
    case "fennec": {
      const mapped = Object.keys(config.mapping).length;
      return `${config.onlyWhenAsked ? "A lead in Customers when somebody presses Make a lead on a response" : "A lead in Customers per response"}, ${mapped} field${mapped === 1 ? "" : "s"} mapped`;
    }
    case "growth":
      return "A sign-up in Marketing per response whose agreement is ticked, confirmed by email first";
    case "growth_survey":
      return "An answer to a survey in Marketing per response, joined to a person only by Marketing's own email link or a proven address; files and signatures stay here";
    case "sechura": {
      const matched = Object.keys(config.mapping).length;
      return `A record on ${config.boardName} in Work per response, ${matched} field${matched === 1 ? "" : "s"} matched`;
    }
  }
}

/** Where a destination's deliveries go, in the words a delete confirm names. */
function target(destination: DestinationView): string {
  const config = destination.config;
  switch (config.type) {
    case "email_notify": return config.to.join(", ");
    case "auto_reply": return "respondents";
    case "webhook": return config.url;
    case "fennec": return "Customers";
    case "growth": return "Marketing";
    case "growth_survey": return "Marketing";
    case "sechura": return `${config.boardName} in Work`;
  }
}

function disabledReasonCopy(reason: string): string {
  if (reason === "receiver_gone") return "Delivery stopped: the receiver answered that this address is gone (HTTP 410). Re-enable it once the receiver is back.";
  return `Delivery stopped: ${reason}.`;
}

/** A destination's state, as a word and an icon (canon 6). */
function state(destination: DestinationView): { word: string; tone: ChipTone; icon: IconName } {
  if (destination.disabledReason) return { word: "Stopped", tone: "danger", icon: "alert-triangle" };
  if (destination.enabled && destination.blocked) return { word: "Not sending", tone: "warning", icon: "alert-triangle" };
  if (destination.enabled && destination.config.type === "fennec" && destination.config.onlyWhenAsked) return { word: "When asked", tone: "info", icon: "circle-check" };
  return destination.enabled
    ? { word: "On", tone: "success", icon: "circle-check" }
    : { word: "Off", tone: "quiet", icon: "circle-slash" };
}

export function DestinationCard({
  destination,
  emailFields,
  mappableFields,
  growthForms = [],
  growthSurveys = [],
  fields = [],
  log,
  logCapped,
  setLeads,
  update,
  rotate,
  setEnabled,
  remove,
  sendTest,
  replay,
}: {
  destination: DestinationView;
  emailFields: EmailFieldOption[];
  mappableFields: MappableField[];
  /** For a Growth destination's edit: Growth's forms and the form's fields by id. */
  growthForms?: GrowthFormOption[];
  /** For a Growth survey destination's edit: Growth's longer surveys. */
  growthSurveys?: GrowthSurveyOption[];
  fields?: FieldOption[];
  log: DeliveryLogRow[];
  logCapped: boolean;
  setLeads: (when: "every" | "asked") => Promise<{ error?: string }>;
  update: (input: DestinationInput) => Promise<{ ok: true } | { error: string }>;
  rotate: () => Promise<{ secret: string } | { error: string }>;
  setEnabled: (enabled: boolean) => Promise<{ ok: true; requeued?: number } | { error: string }>;
  remove: () => Promise<{ ok: true } | { error: string }>;
  sendTest: () => Promise<{ statusCode: number } | { error: string }>;
  replay: (deliveryId: string) => Promise<{ deliveryId: string } | { error: string }>;
}) {
  const [editOpen, setEditOpen] = useState(false);
  const [secret, setSecret] = useState<string>();
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string }>();
  const [pending, startTransition] = useTransition();

  const label = TYPE_LABELS[destination.type];
  const testable = destination.type === "webhook" || destination.type === "fennec";
  const chip = state(destination);

  function enable(on: boolean) {
    startTransition(async () => {
      try {
        const result = await setEnabled(on);
        if ("error" in result) {
          toastError(on ? "Destination not enabled" : "Destination not disabled", humanError(result.error));
          return;
        }
        const resent = result.requeued ?? 0;
        toast(on ? "Destination enabled" : "Destination disabled", {
          tone: "success",
          ...(resent > 0 ? { description: `Resending ${resent} ${resent === 1 ? "delivery" : "deliveries"} that failed while it was off.` } : {}),
        });
      } catch (err) {
        if (isRedirect(err)) throw err;
        toastError(on ? "Destination not enabled" : "Destination not disabled", err);
      }
    });
  }

  // For the ⋯ menu: each resolves to `{ error }` for RowActions' toast,
  // in the page's own words rather than the wire code.
  async function rotateSecret() {
    const result = await rotate();
    if ("error" in result) return { error: humanError(result.error) };
    setSecret(result.secret);
    toast("Secret rotated", { tone: "success", description: "Copy the new one now: it is shown once." });
  }

  async function del() {
    const result = await remove();
    if ("error" in result) return { error: humanError(result.error) };
    toast("Destination deleted", { tone: "success" });
  }

  function runTest() {
    setTestResult(undefined);
    startTransition(async () => {
      try {
        const result = await sendTest();
        if ("error" in result) {
          // A private address this server does try (it allows them) usually has nothing listening: say which kind it is.
          const local = result.error === "unreachable" && destination.config.type === "webhook" && privateAddress(destination.config.url);
          setTestResult({ ok: false, text: `Test failed: ${humanError(result.error)}${local ? " It is a private or local address, so it is only reachable from inside this server's network." : ""}` });
          toastError("Test not sent", humanError(result.error));
          return;
        }
        const ok = result.statusCode >= 200 && result.statusCode < 300;
        // A test is not a delivery: it is not logged below or counted in the figures, so the result says it all here.
        setTestResult({
          ok,
          text: ok
            ? `Test delivered: the receiver answered HTTP ${result.statusCode}. Tests are not added to the delivery log.`
            : `Test failed: the receiver answered HTTP ${result.statusCode}. Real responses would fail the same way until it answers with a 2xx code. Tests are not added to the delivery log.`,
        });
        toast(ok ? "Test delivered" : "Test refused", {
          tone: ok ? "success" : "danger",
          description: `The receiver answered HTTP ${result.statusCode}.`,
        });
      } catch (err) {
        if (isRedirect(err)) throw err;
        setTestResult({ ok: false, text: "The test could not be sent. Try again." });
        toastError("Test not sent", err);
      }
    });
  }

  async function submitEdit(input: DestinationInput): Promise<{ error?: string }> {
    const result = await update(input);
    if ("error" in result) return { error: humanError(result.error) };
    toast("Destination saved", { tone: "success" });
    return {};
  }

  const logged = log.length === 0 ? ""
    : log.length === 1 ? ", and its 1 logged delivery goes with it"
    : `, and its ${logCapped ? "latest " : ""}${log.length} logged deliveries${logCapped ? " and every older one" : ""} go with it`;

  return (
    <Card role="region" aria-label={label} id={`destination-${destination.id}`} className="scroll-mt-6">
      <CardHeader
        title={label}
        subtitle={summary(destination, emailFields)}
        aside={<Chip tone={chip.tone} icon={<Icon name={chip.icon} size={14} />}>{chip.word}</Chip>}
        actions={<>
          {/* Deliberate: testing stays available on a DISABLED destination —
              the whole point is testing the endpoint before re-enabling it. */}
          {testable ? <Button type="button" size="sm" loading={pending} onClick={runTest}><Icon name="send" />Send test</Button> : null}
          <RowActions
            label={`Actions for ${label} destination`}
            actions={[
              { label: "Edit", run: () => setEditOpen(true) },
              {
                label: "Rotate secret",
                hidden: destination.type !== "webhook",
                run: rotateSecret,
                confirm: {
                  title: "Rotate the webhook secret?",
                  message: "The current secret stops verifying signatures at once. The new one is shown once, for your receiver.",
                  confirmLabel: "Rotate secret",
                },
              },
              {
                label: destination.enabled ? "Disable" : "Enable",
                run: () => enable(!destination.enabled),
              },
              {
                label: "Delete",
                tone: "danger",
                run: del,
                confirm: {
                  title: `Delete the ${label} destination?`,
                  message: `Responses stop going to ${target(destination)}${logged}. This can't be undone.`,
                  confirmLabel: "Delete destination",
                },
              },
            ]}
          />
        </>}
        ruled
      />
      <CardBody>
        <div className="grid gap-4">
          {destination.disabledReason ? (
            <Alert
              tone="danger"
              action={<Button type="button" size="sm" disabled={pending} onClick={() => enable(true)}>Re-enable</Button>}
            >
              {disabledReasonCopy(destination.disabledReason)}
            </Alert>
          ) : null}
          {destination.enabled && destination.blocked ? <Alert tone="warning" live="off">{destination.blocked}</Alert> : null}
          {destination.enabled && destination.config.type === "fennec" && destination.config.onlyWhenAsked ? (
            <Alert tone="info" live="off" action={<EveryResponseALead setLeads={setLeads} />}>
              Each new response can become a lead by itself instead.
            </Alert>
          ) : null}
          {testResult ? (
            <Alert tone={testResult.ok ? "success" : "danger"} size="sm" onDismiss={() => setTestResult(undefined)}>
              {testResult.text}
            </Alert>
          ) : null}
          <KeyFacts
            columns={2}
            items={[
              { key: "delivered", label: "Delivered, last 24 hours", value: String(destination.delivered24h), figure: true },
              {
                key: "failed",
                label: "Failed, last 24 hours",
                value: String(destination.failed24h),
                figure: true,
                tone: destination.failed24h > 0 ? "urgent" : undefined,
              },
              ...(destination.notSent24h > 0 ? [{ key: "not-sent", label: "Not sent, last 24 hours", value: String(destination.notSent24h), figure: true, tone: "attention" as const }] : []),
            ]}
          />
          <DeliveryLog rows={log} capped={logCapped} replay={replay} />
        </div>
      </CardBody>

      {editOpen ? (
        <DestinationDialog
          open
          onOpenChange={(open) => {
            if (!open) setEditOpen(false);
          }}
          type={destination.type}
          initial={destination}
          emailFields={emailFields}
          mappableFields={mappableFields}
          growthForms={growthForms}
          growthSurveys={growthSurveys}
          fields={fields}
          submit={submitEdit}
        />
      ) : null}
      {secret !== undefined ? <SecretReveal secret={secret} onClose={() => setSecret(undefined)} /> : null}
    </Card>
  );
}
