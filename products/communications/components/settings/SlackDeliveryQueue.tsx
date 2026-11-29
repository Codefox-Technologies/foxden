"use client";
import { useEffect, useMemo, useState } from "react";
import { formatDateTime } from "@codefox/shared/format";
import { api, errorMessage, write } from "@/lib/client/api";
import type { SlackDeliveryView } from "@/lib/client/types";
import { slackErrorWords, slackKindWords, slackStateWords } from "@/lib/slack/words";
import { Button, Card, Chip, type ChipTone } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { FilterPicker } from "@/packages/brand/react/Filter";
import { RowActions } from "@/packages/brand/react/RowActions";
import { Loading, SkeletonCard } from "@/packages/brand/react/Skeleton";
import { ErrorNotice } from "../ErrorNotice";
import "./settings.css";

/**
 * Everything still waiting, failed, held or dead (spec §7), as the suite's table.
 *
 * It was eight columns of a hand-rolled `.settings-table` with two buttons in the last
 * cell, which on a phone was a sideways scroll with a pair of live controls at the end of
 * it. `.fx-table-stack` turns each row into one labelled record below 640px, the two
 * buttons are the suite's ⋯ menu — so Discard asks before it acts — and the two filters
 * are what makes a hundred rows readable: the queue is almost always long for one reason
 * (one inbox, or one state), and the whole question an operator has is which.
 */

/** "3 updates are" / "1 update is" — shared with the cards above, which count the same rows. */
export function updates(n: number): string {
  return `${n} ${n === 1 ? "update is" : "updates are"}`;
}

// The error words are written to sit mid-sentence ("the channel was archived"); a cell starts with a capital.
const firstUp = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** Waiting and sending are in hand; retrying and held need a look; not sent is over. */
const TONE: Record<string, ChipTone> = {
  pending: "quiet",
  sending: "accent",
  failed: "warning",
  held: "warning",
  dead: "danger",
};

export function SlackDeliveryQueue({ userId, changes }: { userId: string; changes: number }) {
  const headers = { "X-Communications-User": userId };
  const [rows, setRows] = useState<SlackDeliveryView[]>();
  const [loadError, setLoadError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [inbox, setInbox] = useState("");
  const [state, setState] = useState("");
  const load = () =>
    api<SlackDeliveryView[]>("/slack/deliveries", { headers })
      .then((data) => {
        setRows(data);
        setLoadError("");
      })
      .catch((err) => setLoadError(errorMessage(err)));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, changes]);

  // Both filters offer only what the queue actually holds, with its count: a state nothing
  // is in is a row that answers "why is this list short?" with "it isn't".
  const facets = useMemo(() => {
    const inboxes = new Map<string, number>();
    const states = new Map<string, number>();
    for (const row of rows ?? []) {
      inboxes.set(row.inboxName, (inboxes.get(row.inboxName) ?? 0) + 1);
      states.set(row.state, (states.get(row.state) ?? 0) + 1);
    }
    return {
      inboxes: [...inboxes].map(([name, count]) => ({ value: name, label: name, hint: String(count) })),
      states: [...states].map(([value, count]) => ({ value, label: slackStateWords(value), hint: String(count) })),
    };
  }, [rows]);
  const shown = (rows ?? []).filter((row) => (!inbox || row.inboxName === inbox) && (!state || row.state === state));
  const filtered = Boolean(inbox || state);

  // Run from RowActions, which answers with its `done` toast or the refusal.
  async function act(row: SlackDeliveryView, action: "retry" | "discard") {
    setBusyId(row.id);
    try {
      setRows(await write<SlackDeliveryView[]>(`/slack/deliveries/${row.id}/${action}`, {}, "POST", headers));
    } finally {
      setBusyId(null);
    }
  }

  if (!rows && loadError)
    return (
      <Card role="region" aria-label="Unsent updates" title="Unsent updates">
        <ErrorNotice retryLabel="Reload the queue" onRetry={() => void load()}>
          {loadError}
        </ErrorNotice>
      </Card>
    );
  if (!rows)
    return (
      <Loading label="Loading the delivery queue">
        <SkeletonCard lines={5} />
      </Loading>
    );

  return (
    <Card role="region" aria-label="Unsent updates"
      title="Unsent updates"
      subtitle={rows.length ? `${updates(rows.length)} not yet in Slack.` : "Every notice has reached Slack."}
      actions={
        <Button type="button" variant="ghost" size="sm" onClick={() => void load()}>
          Refresh
        </Button>
      }
    >
      {loadError && (
        <div className="settings-body">
          <p role="alert" className="error">
            {loadError}
          </p>
        </div>
      )}
      {rows.length > 0 && (
        <div className="settings-body">
          <div className="fx-page-actions">
            <FilterPicker label="Inbox" options={facets.inboxes} value={inbox} onValueChange={setInbox} size="sm" />
            <FilterPicker label="State" options={facets.states} value={state} onValueChange={setState} size="sm" />
            <span className="fx-hint">
              {shown.length} of {rows.length}
            </span>
          </div>
        </div>
      )}
      {shown.length === 0 ? (
        <div className="settings-body">
          <EmptyState
            bare
            filtered={filtered}
            headingLevel={3}
            title={filtered ? "Nothing in this part of the queue" : "Nothing waiting"}
            // The card subtitle already says every notice reached Slack; the empty state does not say it twice.
            hint={filtered ? "Clear a filter to see the rest." : undefined}
          />
        </div>
      ) : (
        <div className="settings-table-scroll">
          <table className="fx-table fx-table-stack">
            <thead>
              <tr>
                <th>What</th>
                <th>Inbox</th>
                <th className="fx-col-optional">Queued</th>
                <th>State</th>
                <th className="fx-col-optional">Tries</th>
                <th>Last error</th>
                <th className="fx-col-secondary">Next try</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <tr key={row.id}>
                  <td className="fx-cell-primary fx-cell-title">
                    {row.conversationId ? (
                      <a href={`/inbox?conversation=${encodeURIComponent(row.conversationId)}`}>{slackKindWords(row.kind)}</a>
                    ) : (
                      slackKindWords(row.kind)
                    )}
                  </td>
                  <td data-label="Inbox">{row.inboxName}</td>
                  <td className="fx-col-optional" data-label="Queued">
                    {formatDateTime(row.createdAt)}
                  </td>
                  <td className="fx-cell-end">
                    <Chip tone={TONE[row.state] ?? "neutral"}>{slackStateWords(row.state)}</Chip>
                  </td>
                  <td className="fx-col-optional fx-num" data-label="Tries">
                    {row.attempts}
                  </td>
                  <td data-label="Error">{firstUp(slackErrorWords(row.lastError))}</td>
                  <td className="fx-col-secondary" data-label="Next try">
                    {row.state === "pending" || row.state === "failed" ? formatDateTime(row.nextAttemptAt) : ""}
                  </td>
                  <td className="fx-cell-end">
                    <RowActions
                      label={`Actions for this ${slackKindWords(row.kind).toLowerCase()}`}
                      actions={[
                        {
                          label: "Retry now",
                          hidden: !(row.state === "failed" || row.state === "held" || row.state === "dead"),
                          disabled: busyId === row.id,
                          run: () => act(row, "retry"),
                          done: "Sending it again now.",
                        },
                        {
                          label: "Discard",
                          tone: "danger",
                          hidden: row.state === "sending",
                          disabled: busyId === row.id,
                          run: () => act(row, "discard"),
                          done: "Update discarded. It will not be posted.",
                          confirm: {
                            title: "Discard this update?",
                            message: "It will never be posted to Slack. The conversation stays in Culpeo.",
                            confirmLabel: "Discard",
                          },
                        },
                      ]}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
