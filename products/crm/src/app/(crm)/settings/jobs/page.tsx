import { and, asc, count, desc, eq } from "drizzle-orm";
import { ListChecks } from "lucide-react";
import { getLocale } from "next-intl/server";
import { db } from "@/db/client";
import { jobOutbox } from "@/db/schema";
import { requireAdmin } from "@/lib/session";
import { pageParam } from "@/lib/pager";
import { ListFilterBar } from "@/components/list-filter-bar";
import { FilterMenu } from "@brand/react/Filter";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { LinkButton, Pager } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { SettingsPageHeader, SettingsSection, SettingsStack } from "../components";
import { JobsTable } from "./jobs-table";
import { SETTINGS_HEADS } from "../heads";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

const STATUSES = ["pending", "running", "done", "failed", "dead"] as const;
type Status = (typeof STATUSES)[number];

function isStatus(v: unknown): v is Status {
  return typeof v === "string" && (STATUSES as readonly string[]).includes(v);
}

/**
 * The job queue.
 *
 * It used to be `listJobs(db, { limit: 100 })` under a header that said so out
 * loud — "the 100 most recent jobs" — which means a `dead` job older than the
 * last hundred outbox writes was unreachable from the browser, and a dead job
 * is the one thing this screen exists to find. The query runs here rather than
 * through `listJobs` because that reader takes no offset, and the status chips
 * are tallied here too — scoped to the kind facet, so the row that filters the
 * table is also the health read an admin opens this page for, and pressing a
 * chip produces the number it advertised.
 */
export default async function JobQueuePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const page = pageParam(params.page);
  const status = isStatus(params.status) ? params.status : undefined;
  const kind = typeof params.kind === "string" && params.kind ? params.kind : undefined;

  const where = and(
    status ? eq(jobOutbox.status, status) : undefined,
    kind ? eq(jobOutbox.kind, kind) : undefined,
  );

  const [, locale, rows, [totals], tallies, kinds] = await Promise.all([
    requireAdmin(),
    getLocale(),
    db
      .select()
      .from(jobOutbox)
      .where(where)
      // created_at alone is not a total order here either — a transaction
      // enqueues several jobs at the same now(), and an ambiguous sort makes
      // two pages repeat and skip rows.
      .orderBy(desc(jobOutbox.createdAt), desc(jobOutbox.id))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    db.select({ total: count() }).from(jobOutbox).where(where),
    // Scoped to the kind facet, not the whole outbox: the chips carry `kind`
    // through in their own hrefs, so a whole-queue tally advertised a number
    // that pressing it could not produce.
    db
      .select({ status: jobOutbox.status, count: count() })
      .from(jobOutbox)
      .where(kind ? eq(jobOutbox.kind, kind) : undefined)
      .groupBy(jobOutbox.status),
    db.selectDistinct({ kind: jobOutbox.kind }).from(jobOutbox).orderBy(asc(jobOutbox.kind)),
  ]);

  const total = totals?.total ?? 0;
  const byStatus = new Map(tallies.map((t) => [t.status, t.count]));
  const all = tallies.reduce((n, t) => n + t.count, 0);

  const chipHref = (next: string) => {
    const q = new URLSearchParams();
    if (next) q.set("status", next);
    if (kind) q.set("kind", kind);
    // No `page`: a different status has a different set of rows, so carrying
    // the offset would land on an empty screen.
    return q.toString() ? `/settings/jobs?${q.toString()}` : "/settings/jobs";
  };

  const chip = (label: string, n: number) => (
    <span className="flex items-center gap-1.5">
      {label}
      <span className="tabular-nums opacity-70">{n}</span>
    </span>
  );

  return (
    <div>
      <SettingsPageHeader
        icon={ListChecks}
        title={SETTINGS_HEADS.jobs.title}
        description={SETTINGS_HEADS.jobs.description}
      />

      <SettingsStack>
        <SettingsSection
          title="Outbox jobs"
          description="Newest first. The counts cover every page of the current filter, not just this one."
          flush
        >
          <div className="px-5 pt-4">
            <SegmentedLinks
              className="mb-3 max-w-full overflow-x-auto"
              label="Job status"
              value={status ?? ""}
              href={chipHref}
              options={[
                { value: "", label: chip("All", all) },
                ...STATUSES.map((s) => ({
                  value: s,
                  label: chip(s, byStatus.get(s) ?? 0),
                })),
              ]}
            />

            <ListFilterBar>
              {status ? <input type="hidden" name="status" value={status} /> : null}
              <FilterMenu
                submitOnChange
                clearLabel="Clear filters"
                defaultValue={{ kind: kind ?? "" }}
                facets={[{ name: "kind", label: "Kind", anyLabel: "All kinds", options: kinds.map((k) => k.kind) }]}
              />
            </ListFilterBar>
          </div>

          {rows.length === 0 ? (
            <div className="px-5 pb-5">
              {status || kind ? (
                <EmptyState
                  filtered
                  title="No jobs match"
                  hint={`Nothing ${status ? `with status ${status}` : ""}${status && kind ? " and " : ""}${kind ? `of kind ${kind}` : ""}.`}
                  action={
                    <LinkButton href="/settings/jobs" size="sm">
                      Show all jobs
                    </LinkButton>
                  }
                />
              ) : total === 0 ? (
                <EmptyState
                  fox="stretch"
                  title="No jobs yet"
                  hint="The outbox is empty; nothing queued, running, or failed."
                />
              ) : (
                <EmptyState
                  filtered
                  title="Nothing on this page"
                  hint={`The queue holds ${total} jobs.`}
                  action={
                    <LinkButton href={chipHref(status ?? "")} size="sm">
                      Back to the first page
                    </LinkButton>
                  }
                />
              )}
            </div>
          ) : (
            // A bare select brings the lease bookkeeping along too, which is a
            // superset of what `JobRow` names, so the table's contract holds.
            <JobsTable jobs={rows} locale={locale} />
          )}

          <div className="border-t border-border/60 px-5 py-3 empty:hidden">
            <Pager
              path="/settings/jobs"
              param="page"
              page={page}
              pageSize={PAGE_SIZE}
              total={total}
              shown={rows.length}
            />
          </div>
        </SettingsSection>
      </SettingsStack>
    </div>
  );
}
