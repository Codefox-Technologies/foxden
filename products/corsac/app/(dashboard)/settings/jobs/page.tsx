import type { Metadata } from "next";
import { formatDateTime } from "@codefox/shared/format";
import { enumParam } from "@codefox/shared/list/params.ts";
import dash from "@/components/dashboard/dashboard.module.css";
import { requireAdminPageUser } from "@/lib/auth/require-page-user";
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { documents } from "@/lib/db/schema";
import { listJobs, type JobKind } from "@/lib/jobs/service";
import { jobDocumentId, jobSummary } from "@/lib/jobs/view";
import { Chip, type ChipTone } from "@/packages/brand/react/controls";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand, ScopeLine } from "@/packages/brand/react/Frame";
import { RowActions } from "@/packages/brand/react/RowActions";
import { Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { Tabs } from "@/packages/brand/react/Tabs";
import { retryJobAction } from "../actions";
import s from "../settings.module.css";
import { withBasePath } from "@codefox/shared/http/base-path.ts";

export const metadata: Metadata = { title: "Jobs" };
export const dynamic = "force-dynamic";

/** Spec §9: the admin jobs view ships day one — a dead sweep has to be
    visible here before a customer notices it downstream. */

const LIMIT = 200;

const STATUSES = ["pending", "running", "done", "failed", "dead"] as const;
type Status = (typeof STATUSES)[number];

/** Only these two states are the operator's to move; see retryJobAction. */
const RETRYABLE = new Set<string>(["failed", "dead"]);

/** Each state's word and tone (canon 6): a failed job retries on its own, so it
    needs watching; a dead one has spent its attempts and needs a person. */
const STATUS: Record<Status, { label: string; tone: ChipTone }> = {
  pending: { label: "Pending", tone: "quiet" },
  running: { label: "Running", tone: "info" },
  done: { label: "Done", tone: "success" },
  failed: { label: "Failed", tone: "warning" },
  dead: { label: "Gave up", tone: "danger" },
};

/** What each kind of background work is called to a person. */
const KIND_LABEL: Record<JobKind, string> = {
  "email.send": "Send an email",
  "email.completion": "Send the completed copy",
  "seal.terminal": "Seal the document",
  "seal.timestamp": "Timestamp the seal",
  "chain.anchor": "Anchor the audit trail",
  "webhook.deliver": "Deliver a webhook",
  "reminder.sweep": "Send due reminders",
  "directlink.reap": "Clear old direct links",
  "testmode.purge": "Clear test documents",
  "chain.reconcile": "Check the audit trail",
  "suite.notify": "Notify the suite",
  "library.file": "File in Library",
  "bulk.send": "Send a bulk batch",
  "people.sync_from_admin": "Update people from Admin",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default async function SettingsJobsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  await requireAdminPageUser();
  const { status } = await searchParams;
  // An unknown status is not an error page — it is simply no filter.
  const active = enumParam(status, STATUSES);
  const listed = await listJobs(db, { status: active, limit: LIMIT });
  // Trouble first: gave up, then failed, then the rest in the order they came.
  const rank = (st: string) => (st === "dead" ? 0 : st === "failed" ? 1 : 2);
  const jobs = [...listed].sort((a, b) => rank(a.status) - rank(b.status));
  const docIds = [...new Set(jobs.map((j) => jobDocumentId(j.payload)).filter(Boolean))];
  const titles = new Map(
    docIds.length
      ? (await db.select({ id: documents.id, title: documents.title }).from(documents).where(inArray(documents.id, docIds))).map(
          (d) => [d.id, d.title] as const,
        )
      : [],
  );

  // Counted off the rows the table draws (canon 10).
  const count = (st: Status) => jobs.filter((j) => j.status === st).length;
  const description = active
    ? `${plural(jobs.length, `${STATUS[active].label.toLowerCase()} job`)}`
    : [
        jobs.length > 0 ? `${plural(jobs.length, "job")} shown (up to ${LIMIT})` : "No jobs yet",
        `${count("pending")} waiting to run`,
        ...(count("failed") ? [`${count("failed")} failed and retrying`] : []),
        ...(count("dead") ? [`${count("dead")} gave up, waiting for a retry`] : []),
        jobs.length > 0 && count("failed") + count("dead") === 0 ? "everything is running" : "",
      ]
        .filter(Boolean)
        .join(" · ");

  return (
    <>
      <HeadBand composition="collection" className={dash.band}>
        <PageHeader title="Jobs" description={description} />
        <ScopeLine scope="Background work">
          , the {LIMIT} most recent jobs by the time they run · a failed job retries on its own with backoff; one that gave up
          runs again only when you retry it
        </ScopeLine>
        <Tabs
          flush
          label="Job status"
          value={active ?? "all"}
          items={[
            { value: "all", label: "All", href: withBasePath("/settings/jobs") },
            ...STATUSES.map((st) => ({ value: st, label: STATUS[st].label, href: withBasePath(`/settings/jobs?status=${st}`) })),
          ]}
        />
      </HeadBand>

      <div className={s.body}>
        <Table caption="Jobs" layout="fixed" stack>
          <THead>
            <Tr>
              <Th width={170}>Kind</Th>
              <Th width={100}>Status</Th>
              <Th width={90} numeric>
                Attempts
              </Th>
              <Th width={150}>Runs</Th>
              <Th width={150}>Finished</Th>
              <Th>Details</Th>
              <Th>Problem</Th>
              <Th width={56}>
                <span className="fx-sr-only">Actions</span>
              </Th>
            </Tr>
          </THead>
          <TBody>
            {jobs.length === 0 ? (
              <TableEmpty
                columns={8}
                bare
                filtered={Boolean(active)}
                title={active ? `No ${STATUS[active].label.toLowerCase()} jobs` : "No jobs yet"}
                hint={active ? "Choose All to see every job." : "Nothing has been queued yet."}
              />
            ) : (
              jobs.map((j) => {
                const docId = jobDocumentId(j.payload);
                const summary = jobSummary(j.payload, docId ? titles.get(docId) : undefined);
                const trouble = j.status === "failed" || j.status === "dead";
                const st = STATUS[j.status as Status];
                return (
                  <Tr key={j.id}>
                    <Td>
                      <span>{KIND_LABEL[j.kind as JobKind] ?? "Background work"}</span>
                    </Td>
                    <Td>
                      <Chip tone={st?.tone ?? "quiet"}>{st?.label ?? j.status}</Chip>
                    </Td>
                    <Td numeric>
                      {j.attempts}/{j.maxAttempts}
                    </Td>
                    <Td>{formatDateTime(j.runAt)}</Td>
                    <Td>{j.doneAt ? formatDateTime(j.doneAt) : "Not yet"}</Td>
                    <Td title={summary || undefined}>{summary}</Td>
                    {/* The error reads in two lines; the whole of it is the title. */}
                    <Td clamp={2} title={j.lastError ?? undefined}>
                      {trouble ? j.lastError : ""}
                    </Td>
                    <Td align="end">
                      {/* The row comes back as pending (attempts reset, error
                          gone); the toast says so where the menu was. */}
                      <RowActions
                        label={`Actions for ${KIND_LABEL[j.kind as JobKind] ?? "background"} job`}
                        actions={[
                          {
                            label: "Retry",
                            hidden: !RETRYABLE.has(j.status),
                            run: retryJobAction.bind(null, j.id),
                            done: "The job is queued to run again",
                          },
                        ]}
                      />
                    </Td>
                  </Tr>
                );
              })
            )}
          </TBody>
        </Table>
      </div>
    </>
  );
}
