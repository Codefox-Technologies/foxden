"use client";
import { useEffect, useState } from "react";
import { SettingsGroup } from "@brand/react/Frame";
import { ActivityLog } from "@brand/react/ActivityLog";
import { Button } from "@brand/react/controls";
import { Alert } from "@brand/react/Notice";
import { EmptyState } from "@brand/react/feedback";
import { SETTINGS_PAGE_NAMES } from "@codefox/shared/access";
import { api } from "@/lib/api";
import { activityActor, type ActivityView } from "@/lib/activity-actions";

type Page = { entries: ActivityView[]; next: string | null };

export function ActivityLogPanel() {
  // `before` of page n is the `next` of page n - 1.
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
        <ActivityLog
          caption={SETTINGS_PAGE_NAMES.activity}
          switchKey="arctic.activity.view"
          loading={!page}
          entries={(page?.entries ?? []).map((entry) => ({ id: entry.id, at: entry.at, who: activityActor(entry.actor), what: entry.label }))}
          empty={{ title: "Nothing on this page", hint: "Go back to see newer changes." }}
          pagination={pager}
        />
      )}
    </SettingsGroup>
  );
}
