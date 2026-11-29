"use client";

import { Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Meter } from "@/packages/brand/react/Notice";
import { Glance, GlanceList, GlanceRow } from "../page-frame";
import type { DeliveryLogRow } from "./DeliveryLog";
import { TYPE_LABELS, type DestinationType, type DestinationView } from "./DestinationDialog";

const FAILED = new Set(["failed", "dead"]);

const KINDS: Array<{ type: DestinationType; line: string }> = [
  { type: "email_notify", line: "Tell your team, per response or as a digest." },
  { type: "auto_reply", line: "Thank the respondent at the address they gave." },
  { type: "webhook", line: "Post each response, signed, to your own service." },
  { type: "fennec", line: "Open a lead in Fennec, the den's CRM." },
];

/** The newest delivery in the logs that passes `keep`, as an ISO time. */
function latest(logs: DeliveryLogRow[][], keep: (row: DeliveryLogRow) => boolean): string | undefined {
  return logs.flat().filter(keep).map((row) => row.at).sort().at(-1);
}

/** Destinations' side column: how delivery is going, where each destination sits on the page, and what else could receive responses. */
export function DestinationsAside({
  views,
  logs,
  fennecPaired,
}: {
  views: DestinationView[];
  logs: DeliveryLogRow[][];
  fennecPaired: boolean;
}) {
  const delivered = views.reduce((sum, view) => sum + view.delivered24h, 0);
  const failed = views.reduce((sum, view) => sum + view.failed24h, 0);
  const total = delivered + failed;
  const rate = total ? Math.round((delivered / total) * 100) : null;
  const lastSuccess = latest(logs, (row) => row.status === "delivered");
  const lastFailure = latest(logs, (row) => FAILED.has(row.status));
  const inUse = new Set(views.map((view) => view.type));

  return (
    <>
      <Glance
        fox
        title="Delivery health"
        figure={rate === null ? "Quiet" : `${rate}% delivered`}
        subtitle={rate === null ? "Nothing was sent in the last 24 hours." : "Of everything sent in the last 24 hours."}
      >
        <div className="grid gap-4">
          {rate !== null ? (
            <Meter
              label="Delivered, last 24 hours"
              value={delivered}
              max={total}
              tone={failed === 0 ? "success" : rate >= 90 ? "warning" : "danger"}
              aria-valuetext={`${delivered} of ${total}`}
            />
          ) : null}
          <GlanceList label="Delivery health">
            <GlanceRow label="Delivered, 24 hours">{delivered}</GlanceRow>
            <GlanceRow label="Failed, 24 hours">{failed}</GlanceRow>
            <GlanceRow label="Last success">{lastSuccess ? <LocalTime at={lastSuccess} format="relative" /> : "None yet"}</GlanceRow>
            <GlanceRow label="Last failure">{lastFailure ? <LocalTime at={lastFailure} format="relative" /> : "None"}</GlanceRow>
          </GlanceList>
        </div>
      </Glance>

      {views.length ? (
        <Glance title="On this form" count={views.length}>
          <ul className="pmps-glance-links" aria-label="Jump to a destination">
            {views.map((view) => {
              const stopped = Boolean(view.disabledReason);
              return (
                <li key={view.id} className="flex items-center justify-between gap-2">
                  <a className="fx-link min-w-0 truncate" href={`#destination-${view.id}`}>{TYPE_LABELS[view.type]}</a>
                  <Chip
                    size="sm"
                    tone={stopped ? "danger" : view.enabled ? "success" : "quiet"}
                    icon={<Icon name={stopped ? "alert-triangle" : view.enabled ? "circle-check" : "circle-slash"} size={12} />}
                  >
                    {stopped ? "Stopped" : view.enabled ? "On" : "Off"}
                  </Chip>
                </li>
              );
            })}
          </ul>
        </Glance>
      ) : null}

      <Glance title="What can receive responses">
        <ul className="grid gap-3" aria-label="Kinds of destination">
          {KINDS.map((kind) => (
            <li key={kind.type} className="grid gap-0.5">
              <span className="flex items-center gap-2 text-sm font-semibold text-fg">
                {TYPE_LABELS[kind.type]}
                {inUse.has(kind.type) ? <Chip size="sm" tone="quiet">In use</Chip> : null}
              </span>
              <span className="pmps-glance-note">
                {kind.type === "fennec" && !fennecPaired ? "Pair Fennec in Settings to send leads there." : kind.line}
              </span>
            </li>
          ))}
        </ul>
      </Glance>
    </>
  );
}
