"use client";

import { Fragment, useState } from "react";
import { Button, Chip, IconButton } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { ReaderTimeline } from "@/packages/brand/react/ReaderTimeline";
import { RowActions, type RowAction } from "@/packages/brand/react/RowActions";
import { Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { ViewFrame, ViewPane, ViewSwitch } from "@/packages/brand/react/ViewSwitch";
import { humanError } from "@/lib/destinations/words";
import { deliveryState } from "../responses/response-words";

/** Status code, duration and error only; headers and bodies never leave the server. */
type DeliveryAttemptView = {
  id: string;
  statusCode: number | null;
  durationMs: number | null;
  error: string | null;
};

export type DeliveryLogRow = {
  id: string;
  event: string;
  status: string;
  attempts: number;
  lastStatusCode: number | null;
  lastError: string | null;
  /** Why it did not go out, in words. */
  reason: string | null;
  /** ISO timestamp of the delivery's creation. */
  at: string;
  attemptRows: DeliveryAttemptView[];
};

/** How many deliveries a card shows before "Show all": the newest, which are the ones a person checks. */
const FIRST = 8;

/** Terminal statuses — the only ones the service will replay. */
const TERMINAL = new Set(["delivered", "failed", "dead", "cancelled"]);

export function DeliveryLog({
  rows,
  capped,
  replay,
}: {
  rows: DeliveryLogRow[];
  capped: boolean;
  replay: (deliveryId: string) => Promise<{ deliveryId: string } | { error: string }>;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, FIRST);

  function toggle(id: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function doReplay(deliveryId: string) {
    const result = await replay(deliveryId);
    if ("error" in result) return { error: humanError(result.error) };
  }

  // A delivery's actions, the same for its table row and its timeline event.
  function deliveryActions(row: DeliveryLogRow): RowAction[] {
    return [
      {
        label: "Replay",
        hidden: !TERMINAL.has(row.status),
        run: () => doReplay(row.id),
        done: "Replay queued",
      },
    ];
  }

  // One footer for both views: the table's own, and the same paging under the timeline.
  const footer = rows.length > FIRST ? (
    <span className="flex flex-wrap items-center justify-between gap-2">
      <span className="fx-settings-hint">
        {all ? `Showing ${capped ? "the latest " : "all "}${rows.length} deliveries.` : `Showing the latest ${FIRST} of ${rows.length}${capped ? "+" : ""}.`}
      </span>
      <Button type="button" size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll((current) => !current)}>
        {all ? "Show fewer" : `Show all ${rows.length}`}
      </Button>
    </span>
  ) : capped ? <span className="fx-settings-hint">Showing the latest 50 deliveries.</span> : undefined;

  return (
    // The table is this log's own view; the timeline is offered beside it, each person's choice kept in their browser.
    <ViewFrame storageKey="pampas.destination-deliveries.view" defaultView="table">
      <div className="flex justify-end">
        <ViewSwitch />
      </div>
      <ViewPane view="table">
        <Table
          caption="Delivery log"
          density="compact"
          stack
          footer={footer}
        >
          <THead>
            <Tr>
              <Th>Event</Th>
              <Th>Status</Th>
              <Th align="end">Attempts</Th>
              <Th align="end">Last code</Th>
              <Th>When</Th>
              <Th width={52}><span className="fx-sr-only">Actions</span></Th>
            </Tr>
          </THead>
          <TBody>
            {rows.length === 0 ? <TableEmpty columns={6} bare headingLevel={3} title="No deliveries yet" hint="Each response this destination sends is listed here." /> : shown.map((row) => {
              const isExpanded = expanded.has(row.id);
              const status = deliveryState(row);
              return (
                <Fragment key={row.id}>
                  <Tr>
                    <Td>
                      <span className="inline-flex items-center gap-1">
                        {row.attemptRows.length > 0 ? (
                          <IconButton
                            type="button"
                            variant="ghost"
                            aria-expanded={isExpanded}
                            aria-label={`${isExpanded ? "Hide" : "Show"} attempts for this ${row.event} delivery`}
                            onClick={() => toggle(row.id)}
                          >
                            <Icon name={isExpanded ? "chevron-down" : "chevron-right"} />
                          </IconButton>
                        ) : null}
                        <code className="fx-code">{row.event}</code>
                      </span>
                    </Td>
                    <Td><Chip tone={status.tone} icon={<Icon name={status.icon} size={14} />}>{status.label}</Chip>{row.reason ? <span className="mt-1 block max-w-[28rem] whitespace-normal text-muted">{row.reason}</span> : null}</Td>
                    <Td numeric>{row.attempts}</Td>
                    <Td numeric>{row.lastStatusCode ?? "—"}</Td>
                    <Td><LocalTime at={row.at} format="relative" /></Td>
                    <Td align="end">
                      <RowActions
                        label={`Actions for this ${row.event} delivery`}
                        actions={deliveryActions(row)}
                      />
                    </Td>
                  </Tr>
                  {isExpanded ? (
                    <Tr>
                      <Td colSpan={6}>
                        <ol className="grid gap-1" aria-label={`Attempts for this ${row.event} delivery`}>
                          {row.attemptRows.map((attempt, index) => (
                            <li key={attempt.id}>
                              <code className="fx-code">
                                #{index + 1} · status {attempt.statusCode ?? "—"} · {attempt.durationMs ?? "—"} ms
                                {attempt.error ? ` · ${humanError(attempt.error)}` : ""}
                              </code>
                            </li>
                          ))}
                        </ol>
                      </Td>
                    </Tr>
                  ) : null}
                </Fragment>
              );
            })}
          </TBody>
        </Table>
      </ViewPane>
      <ViewPane view="timeline">
        <ReaderTimeline
          order="descending"
          groupBy="day"
          timeFormat="relative"
          aria-label="Delivery log"
          empty="No deliveries yet"
          events={shown.map((row) => {
            const status = deliveryState(row);
            return {
              key: row.id,
              at: row.at,
              title: (
                <span className="inline-flex flex-wrap items-center gap-2">
                  <code className="fx-code">{row.event}</code>
                  <Chip tone={status.tone} icon={<Icon name={status.icon} size={14} />}>{status.label}</Chip>
                  {row.reason ? <span className="font-normal text-muted">{row.reason}</span> : null}
                </span>
              ),
              tone: row.status === "delivered" ? "success" : row.status === "failed" || row.status === "dead" ? "danger" : "neutral",
              actionsLabel: `Actions for this ${row.event} delivery`,
              actions: deliveryActions(row),
              fold: row.attemptRows.length > 0 ? true : undefined,
              foldLabel: `${row.attempts} ${row.attempts === 1 ? "attempt" : "attempts"}, last code ${row.lastStatusCode ?? "none"}`,
              children:
                row.attemptRows.length > 0 ? (
                  <ol className="grid gap-1" aria-label={`Attempts for this ${row.event} delivery`}>
                    {row.attemptRows.map((attempt, index) => (
                      <li key={attempt.id}>
                        <code className="fx-code">
                          #{index + 1} · status {attempt.statusCode ?? "none"} · {attempt.durationMs ?? "?"} ms
                          {attempt.error ? ` · ${humanError(attempt.error)}` : ""}
                        </code>
                      </li>
                    ))}
                  </ol>
                ) : undefined,
            };
          })}
        />
        {footer}
      </ViewPane>
    </ViewFrame>
  );
}
