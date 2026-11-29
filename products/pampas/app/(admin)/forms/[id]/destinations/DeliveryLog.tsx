"use client";

import { Fragment, useState } from "react";
import { Button, Chip, IconButton, type ChipTone } from "@/packages/brand/react/controls";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { RowActions } from "@/packages/brand/react/RowActions";
import { Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { humanError } from "./DestinationDialog";

/**
 * Rows shaped by the server page from listDeliveryLog — already redacted and
 * scrubbed at write. Attempt detail carries status code, duration, and error
 * ONLY; headers and bodies never leave the server.
 */
export type DeliveryAttemptView = {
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
  /** ISO timestamp of the delivery's creation. */
  at: string;
  attemptRows: DeliveryAttemptView[];
};

/** How many deliveries a card shows before "Show all": the newest, which are the ones a person checks. */
const FIRST = 8;

/** Terminal statuses — the only ones the service will replay. */
const TERMINAL = new Set(["delivered", "failed", "dead", "cancelled"]);

/** A delivery's state, as a word and an icon (canon 6). */
const STATUS: Record<string, { word: string; tone: ChipTone; icon: IconName }> = {
  pending: { word: "Waiting", tone: "quiet", icon: "clock" },
  running: { word: "Sending", tone: "info", icon: "loader-circle" },
  delivered: { word: "Delivered", tone: "success", icon: "circle-check" },
  failed: { word: "Failed", tone: "danger", icon: "circle-x" },
  dead: { word: "Gave up", tone: "danger", icon: "ban" },
  cancelled: { word: "Cancelled", tone: "quiet", icon: "circle-slash" },
};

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

  return (
    <Table
      caption="Delivery log"
      density="compact"
      stack
      footer={rows.length > FIRST ? (
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="fx-settings-hint">
            {all ? `Showing ${capped ? "the latest " : "all "}${rows.length} deliveries.` : `Showing the latest ${FIRST} of ${rows.length}${capped ? "+" : ""}.`}
          </span>
          <Button type="button" size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll((current) => !current)}>
            {all ? "Show fewer" : `Show all ${rows.length}`}
          </Button>
        </span>
      ) : capped ? <span className="fx-settings-hint">Showing the latest 50 deliveries.</span> : undefined}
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
          const status = STATUS[row.status] ?? { word: row.status, tone: "neutral" as ChipTone, icon: "circle" as IconName };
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
                <Td><Chip tone={status.tone} icon={<Icon name={status.icon} size={14} />}>{status.word}</Chip></Td>
                <Td numeric>{row.attempts}</Td>
                <Td numeric>{row.lastStatusCode ?? "—"}</Td>
                <Td><LocalTime at={row.at} format="relative" /></Td>
                <Td align="end">
                  <RowActions
                    label={`Actions for this ${row.event} delivery`}
                    actions={[
                      {
                        label: "Replay",
                        hidden: !TERMINAL.has(row.status),
                        run: () => doReplay(row.id),
                        done: "Replay queued",
                      },
                    ]}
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
  );
}
