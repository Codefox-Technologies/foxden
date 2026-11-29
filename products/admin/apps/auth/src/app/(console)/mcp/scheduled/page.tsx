import { THead, TBody, Tr } from "@brand/react/Table";
import { ConsoleRowActions, type ConsoleRowAction } from "@/components/row-actions";
import { Badge, Card, Disclosure, Mono, TableWrap, Td, Th, When } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { Alert } from "@brand/react/Notice";
import { WorkspaceHeader } from "@/components/workspace";
import { Person } from "@brand/react/Avatar";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { schedulerDisabled } from "@/suite-mcp/deps";
import { listAllSchedules, type ScheduledJobWithOwner } from "@/modules/suite-schedules/service";
import { setSuiteScheduleAction } from "../../actions";
import { StatusBadge as OutcomeBadge } from "../parts";

export const metadata = { title: "Scheduled actions" };
export const dynamic = "force-dynamic";

const JOB_WORDS: Record<string, string> = { active: "Active", paused: "Paused", cancelled: "Cancelled", completed: "Completed" };

/**
 * Scheduled calls through the `foxden` gateway: what will run, as whom, and
 * how the last run went. An owner sees and can cancel or pause everyone's; a
 * member sees their own. Never the arguments or the result summary: like the
 * activity page, this console shows structure, not another person's content.
 */
export default async function ScheduledCallsPage() {
  const admin = await requireAdmin();
  const owner = admin.role === "owner";
  const jobs = await listAllSchedules(db, owner ? {} : { identityId: admin.identityId });
  const disabled = schedulerDisabled();

  return (
    <div className="admin-page">
      <WorkspaceHeader title="Scheduled actions" description="Work assistants run later or on a repeat." back={{ href: "/assistants", label: "Assistants" }} />

      {disabled && (
        <Alert tone="warning" live="assertive" title="Scheduled calls are switched off">
          Nothing runs and nothing new can be scheduled. Each job runs once for the time it missed when the switch is lifted.
          It is set by <Mono>SUITE_MCP_SCHEDULER_DISABLED</Mono> or <Mono>MCP_DISABLED</Mono>.
        </Alert>
      )}

      <Card title={owner ? "Every scheduled call" : "Your scheduled calls"}>
        {jobs.length === 0 ? (
          <EmptyState bare>Nothing is scheduled. Ask a connected assistant to run something later or on a repeat.</EmptyState>
        ) : (
          <TableWrap stack>
            <THead>
              <Tr>
                {owner && <Th>Person</Th>}
                <Th>Tool</Th>
                <Th>Schedule</Th>
                <Th className="fit">Status</Th>
                <Th className="fit">Last run</Th>
                <Th className="fit" />
              </Tr>
            </THead>
            <TBody>
              {jobs.map((job) => (
                <Tr key={job.id}>
                  {owner && (
                    <Td className="sm:max-w-56 text-fg fx-cell-primary">
                      <Person name={job.name ?? job.email} detail={job.name ? job.email : undefined} />
                    </Td>
                  )}
                  <Td className={owner ? undefined : "fx-cell-primary"}>
                    <Mono>{job.tool}</Mono>
                    {job.label && <span className="block text-xs text-muted-fg">{job.label}</span>}
                  </Td>
                  <Td className="text-muted-fg">
                    {job.schedule}
                    {job.status === "active" && (
                      <span className="fx-hint block">
                        Next <When value={job.nextRunAt} />
                      </span>
                    )}
                  </Td>
                  <Td className="fit">
                    <JobStatus job={job} />
                  </Td>
                  <Td className="fit">
                    {job.lastOutcome ? (
                      <span className="flex flex-col gap-0.5">
                        <OutcomeBadge status={job.lastOutcome} />
                        {job.lastErrorCode && <Mono>{job.lastErrorCode}</Mono>}
                        <When value={job.lastRunAt} />
                      </span>
                    ) : (
                      <span className="text-faint-fg">Not run yet</span>
                    )}
                  </Td>
                  <Td className="fit text-right fx-cell-end">
                    {(job.status === "active" || job.status === "paused") && (
                      <ConsoleRowActions label={`Actions for ${job.tool} (${job.id})`} actions={actionsFor(job)} />
                    )}
                  </Td>
                </Tr>
              ))}
            </TBody>
          </TableWrap>
        )}
      </Card>

      <Disclosure summary="How a scheduled call runs">
        <p>Each run acts as its owner, with the access they hold at that moment. A run that finds that access gone pauses the job.</p>
        <p className="mt-2">Only the owner of a job can resume it, through their own connection.</p>
      </Disclosure>
    </div>
  );
}

function JobStatus({ job }: { job: ScheduledJobWithOwner }) {
  const tone = job.status === "active" ? "good" : job.status === "paused" ? "warn" : "neutral";
  return (
    <span className="flex flex-col gap-0.5">
      <Badge tone={tone} dot>
        {JOB_WORDS[job.status] ?? job.status}
      </Badge>
      {job.status === "paused" && job.pausedReason && <Mono>{job.pausedReason}</Mono>}
    </span>
  );
}

function actionsFor(job: ScheduledJobWithOwner): ConsoleRowAction[] {
  const who = job.name ?? job.email;
  return [
    {
      label: "Pause",
      action: setSuiteScheduleAction,
      fields: { scheduleId: job.id, action: "pause" },
      hidden: job.status !== "active",
    },
    {
      label: "Cancel",
      tone: "danger",
      action: setSuiteScheduleAction,
      fields: { scheduleId: job.id, action: "cancel" },
      confirm: `Cancel ${who}'s scheduled ${job.tool}?\n\nIt will never run again; they would have to schedule it anew.`,
    },
  ];
}
