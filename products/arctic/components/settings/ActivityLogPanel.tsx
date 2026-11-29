"use client";
import { useEffect, useState } from "react";
import { SettingsGroup } from "@brand/react/Frame";
import { Table, THead, TBody, Tr, Th, Td, TableEmpty, TableSkeleton } from "@brand/react/Table";
import { LocalTime } from "@brand/react/LocalTime";
import { Button } from "@brand/react/controls";
import { Alert } from "@brand/react/Notice";
import { EmptyState } from "@brand/react/feedback";
import { SETTINGS_PAGE_NAMES } from "@codefox/shared/access";
import { api } from "@/lib/api";
import type { ActivityView } from "@/lib/activity-actions";

type Page = { entries: ActivityView[]; next: string | null };

/** The person who acted, by name, else address; Arctic itself when nobody signed in did it. */
function actorText(actor: ActivityView["actor"]): string {
  if (actor.kind === "system" || actor.kind === "key") return "Arctic";
  return actor.name || actor.email || "Someone no longer here";
}

/**
 * Settings, Activity log: who changed what in this workspace, newest first (lib/activity.ts). For the people who
 * manage Arctic. The same rows reach Codefox Admin's Activity log when Admin is connected; this page is the
 * workspace's own copy of them, connected or not.
 */
export function ActivityLogPanel() {
  // The pages read so far, newest first: `before` of page n is the `next` of page n - 1.
  const [befores, setBefores] = useState<(string | null)[]>([null]);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  const before = befores[befores.length - 1];

  useEffect(() => {
    let live = true;
    setPage(null);
    setError(null);
    api
      .activity(before)
      .then((p) => live && setPage(p))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : "Could not load the activity log."));
    return () => {
      live = false;
    };
  }, [before]);

  const pager = (
    <div className="flex items-center justify-between gap-2">
      <Button size="sm" disabled={befores.length === 1 || !page} onClick={() => setBefores((b) => b.slice(0, -1))}>
        Newer
      </Button>
      <span className="text-muted" role="status">
        Page {befores.length}
      </span>
      <Button size="sm" disabled={!page?.next} onClick={() => page?.next && setBefores((b) => [...b, page.next])}>
        Older
      </Button>
    </div>
  );

  return (
    <SettingsGroup
      title={SETTINGS_PAGE_NAMES.activity}
      description="Who changed what in this workspace: people and invitations, the company's defaults, the brand, the glossary, the server and deleted meetings. Newest first."
      className="mb-8 last:mb-0"
    >
      {error ? <Alert tone="danger" size="sm" title={error} /> : null}
      {error ? null : page && !page.entries.length && befores.length === 1 ? (
        <EmptyState bare title="Nothing yet" hint="Changes a manager makes here are listed as they happen." />
      ) : (
      <Table caption={SETTINGS_PAGE_NAMES.activity} stack aria-busy={!page && !error} footer={pager}>
        <THead>
          <Tr>
            <Th>When</Th>
            <Th>Who</Th>
            <Th>What</Th>
          </Tr>
        </THead>
        <TBody>
          {!page && !error ? (
            <TableSkeleton rows={4} columns={3} />
          ) : !page?.entries.length ? (
            <TableEmpty columns={3} title="Nothing on this page" hint="Go back to see newer changes." />
          ) : (
            page.entries.map((entry) => (
              <Tr key={entry.id}>
                <Td>
                  <LocalTime at={entry.at} />
                </Td>
                <Td>{actorText(entry.actor)}</Td>
                <Td>{entry.label}</Td>
              </Tr>
            ))
          )}
        </TBody>
      </Table>
      )}
    </SettingsGroup>
  );
}
