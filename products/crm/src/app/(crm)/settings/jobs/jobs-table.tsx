"use client";

import { useState } from "react";
import { Dialog } from "@brand/react/Dialog";
import { ModalContent, ModalFooter } from "@/components/modal";
import { AlertTriangle, ListChecks } from "lucide-react";
import type { JobRow } from "@/modules/jobs/read";
import { Badge, Table, Td, Th, formatDateTime } from "@/components/ui";
import { retryJobAction } from "./actions";

const STATUS_TONE = {
  pending: "neutral",
  running: "accent",
  done: "good",
  failed: "warning",
  dead: "serious",
} as const satisfies Record<JobRow["status"], "neutral" | "accent" | "good" | "warning" | "serious">;

export function JobsTable({ jobs, locale }: { jobs: JobRow[]; locale: string }) {
  const [selected, setSelected] = useState<JobRow | null>(null);

  return (
    <>
      <Table className="fx-table-stack table-fixed">
        <thead>
          <tr>
            <Th>Job</Th>
            <Th className="w-[12%]">Status</Th>
            <Th className="w-[12%]">Attempts</Th>
            <Th className="w-[20%]">Run at</Th>
            <Th className="fx-col-secondary w-[20%]">Created</Th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => (
            <tr
              key={job.id}
              role="button"
              tabIndex={0}
              onClick={() => setSelected(job)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  setSelected(job);
                }
              }}
              className="cursor-pointer transition-colors hover:bg-[var(--fx-hover,var(--fx-accent-soft))] focus-visible:bg-[var(--fx-accent-soft)] focus-visible:outline-none"
            >
              <Td className="fx-cell-primary">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-mono text-xs font-medium text-foreground">{job.kind}</span>
                  {job.lastError ? (
                    <AlertTriangle className="size-3.5 shrink-0 text-[var(--fx-warn)]" aria-label="has error" />
                  ) : null}
                </span>
                <span className="fx-cell-sub font-mono" title={job.id}>{job.id}</span>
              </Td>
              <Td className="fx-cell-end">
                <Badge tone={STATUS_TONE[job.status]} className="fx-chip-dot">{job.status}</Badge>
              </Td>
              <Td data-label="Attempts" className="text-xs tabular-nums text-muted-foreground">
                {job.attempts}/{job.maxAttempts}
              </Td>
              <Td className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                {formatDateTime(job.runAt, locale)}
              </Td>
              <Td className="fx-col-secondary text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                {formatDateTime(job.createdAt, locale)}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>

      <JobDetail job={selected} locale={locale} onClose={() => setSelected(null)} />
    </>
  );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{label}</span>
      <span className="text-sm text-foreground">{children}</span>
    </div>
  );
}

function JobDetail({ job, locale, onClose }: { job: JobRow | null; locale: string; onClose: () => void }) {
  const retryable = job && (job.status === "failed" || job.status === "dead");

  return (
    <Dialog open={!!job} onClose={onClose}>
      {job ? (
        <ModalContent
          size="lg"
          record={null}
          icon={<ListChecks aria-hidden />}
          title={<span className="font-mono">{job.kind}</span>}
          description={job.id}
        >
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <DetailRow label="Status">
                <Badge tone={STATUS_TONE[job.status]} className="fx-chip-dot">{job.status}</Badge>
              </DetailRow>
              <DetailRow label="Attempts">
                <span className="tabular-nums">
                  {job.attempts}/{job.maxAttempts}
                </span>
              </DetailRow>
              <DetailRow label="Run at">{formatDateTime(job.runAt, locale)}</DetailRow>
              <DetailRow label="Created">{formatDateTime(job.createdAt, locale)}</DetailRow>
              <DetailRow label="Done at">{job.doneAt ? formatDateTime(job.doneAt, locale) : "—"}</DetailRow>
              <DetailRow label="Idempotency key">
                <span className="font-mono text-xs break-all">{job.idempotencyKey ?? "—"}</span>
              </DetailRow>
            </div>

            {job.lastError ? (
              <div>
                <p className="mb-1.5 text-xs font-semibold tracking-wide text-danger-600 uppercase">Last error</p>
                <pre className="overflow-x-auto rounded-lg border border-border border-l-2 border-l-[var(--fx-danger)] p-3 text-xs whitespace-pre-wrap text-foreground">
                  {job.lastError}
                </pre>
              </div>
            ) : null}

            <div>
              <p className="mb-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Payload</p>
              <pre className="overflow-x-auto rounded-lg border border-border bg-secondary/40 p-3 text-xs text-muted-foreground">
                {JSON.stringify(job.payload, null, 2)}
              </pre>
            </div>

            {retryable ? (
              <form action={retryJobAction} onSubmit={onClose}>
                <input type="hidden" name="jobId" value={job.id} />
                <ModalFooter
                  label="Retry this job"
                  extra={<span className="text-xs text-muted-foreground">Requeues the same job id and payload with a fresh attempt budget.</span>}
                />
              </form>
            ) : null}
          </div>
        </ModalContent>
      ) : null}
    </Dialog>
  );
}
