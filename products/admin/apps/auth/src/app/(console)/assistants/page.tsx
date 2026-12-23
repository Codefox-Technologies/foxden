import Link from "next/link";
import { Person } from "@brand/react/Avatar";
import { SettingsGroup } from "@brand/react/Frame";
import { Alert } from "@brand/react/Notice";
import { THead, TBody, Tr } from "@brand/react/Table";
import { buttonClass } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { Icon } from "@brand/react/icons";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { SUITE_EVENT_CATALOGUE, SUITE_EVENT_PRODUCTS, SUITE_EVENT_TYPES } from "@codefox/shared/contracts/suite-events.ts";
import { ActionForm } from "@/components/action-form";
import { appDisplayName } from "@/components/app-mark";
import { ConsoleRowActions } from "@/components/row-actions";
import { Badge, Card, Mono, TableWrap, Td, Th, When } from "@/components/ui";
import { WorkspaceHeader } from "@/components/workspace";
import { db } from "@/db/client";
import { installedProducts } from "@/lib/configured-apps";
import { pageAt } from "@/lib/keyset";
import { requireAdmin } from "@/lib/session";
import { standingRules, type RuleKind, type StandingRule } from "@/modules/mcp-events/holds";
import { listDirectives } from "@/modules/mcp-events/service";
import { outsideWaits, suiteRunWithoutAsking } from "@/modules/orgs/service";
import { setupApps } from "@/modules/setup/service";
import { lastDeliveries, listSubscriptions } from "@/modules/suite-events/service";
import { listAllSchedules, type ScheduledJobWithOwner } from "@/modules/suite-schedules/service";
import { schedulerDisabled } from "@/suite-mcp/deps";
import { deleteEventSubscriptionAction, setAssistantHoldAction, setEventSubscriptionEnabledAction, setSuiteScheduleAction } from "../actions";
import { AddSystem } from "./add-system";
import { AskingBeforeActing, lastAskingChange, SendingOutside } from "./asking";
import { readCallParams } from "./call-filters";
import { CallLog } from "./calls";
import { StatusBadge } from "./parts";

export const metadata = { title: "Assistants" };
export const dynamic = "force-dynamic";

export default async function AssistantsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const admin = await requireAdmin();
  const raw = await searchParams;
  const owner = admin.role === "owner";
  const [directives, jobs, destinations, deliveries, runWithoutAsking, lastChange, waits] = await Promise.all([
    owner ? listDirectives(db) : [],
    listAllSchedules(db, owner ? {} : { identityId: admin.identityId }),
    owner ? listSubscriptions(db) : [],
    owner ? lastDeliveries(db) : new Map<string, never>(),
    suiteRunWithoutAsking(db, admin.orgId),
    lastAskingChange(db, admin.orgId).catch(() => undefined),
    outsideWaits(db, admin.orgId),
  ]);
  const held = standingRules(directives);
  // An event of a product this server does not have cannot happen, so it is not offered.
  const installed = installedProducts();
  const eventTypes = SUITE_EVENT_TYPES
    .filter((type) => installed.includes((SUITE_EVENT_PRODUCTS as Record<string, AppId>)[type.split(".")[0]!]!))
    .map((type) => ({ value: type, label: SUITE_EVENT_CATALOGUE[type].describe.replace(/\s*\([^)]*\)/g, "").split(/[.:] /)[0]!.replace(/\.$/, "") }));
  const live = jobs.filter((job) => job.status === "active" || job.status === "paused");

  return (
    <div className="admin-page">
      <WorkspaceHeader
        title="Assistants"
        description="What assistants did, and what they may do."
        actions={<Link href="/connections" className={buttonClass({ variant: "primary" })}><Icon name="plug" />Connect your assistant</Link>}
      />

      {live.length > 0 && schedulerDisabled() && (
        <Alert tone="warning" title="Scheduled calls are switched off">Nothing below under Scheduled runs until the server&apos;s settings allow it again. Each job then runs once for the time it missed.</Alert>
      )}

      {held.length > 0 && (
        <Card id="held" title="Held back" count={held.length}>
          <TableWrap stack>
            <caption>What assistants may not use now</caption>
            <THead>
              <Tr>
                <Th>What</Th>
                <Th className="fit">Since</Th>
                <Th>Reason</Th>
                <Th className="fit"><span className="sr-only">Action</span></Th>
              </Tr>
            </THead>
            <TBody>{held.map((rule) => <HeldRow key={`${rule.kind}:${rule.app}:${rule.target}`} rule={rule} />)}</TBody>
          </TableWrap>
        </Card>
      )}

      <CallLog params={readCallParams(raw)} at={pageAt(raw)} owner={owner} />

      {live.length > 0 && (
        <Card id="scheduled" title="Scheduled" count={live.length} subtitle="Each runs as its owner, with the access they have at that moment. Only they can resume one.">
          <TableWrap stack>
            <caption>Scheduled calls</caption>
            <THead>
              <Tr>
                <Th>Tool</Th>
                {owner && <Th>Person</Th>}
                <Th>Schedule</Th>
                <Th className="fit">Last run</Th>
                <Th className="fit"><span className="sr-only">Actions</span></Th>
              </Tr>
            </THead>
            <TBody>{live.map((job) => <JobRow key={job.id} job={job} owner={owner} />)}</TBody>
          </TableWrap>
        </Card>
      )}

      {owner && (
        <Card id="events" title="Other systems told" count={destinations.length || undefined} subtitle="Each gets a signed message when something happens in a product." actions={<AddSystem types={eventTypes} />}>
          {destinations.length === 0 ? <EmptyState bare>No other system is told yet.</EmptyState> : <TableWrap stack>
            <caption>Where the suite&apos;s events are sent</caption>
            <THead>
              <Tr>
                <Th>System</Th>
                <Th>Told about</Th>
                <Th className="fit">Last message</Th>
                <Th className="fit"><span className="sr-only">Actions</span></Th>
              </Tr>
            </THead>
            <TBody>
              {destinations.map((row) => {
                const last = deliveries.get(row.id);
                return (
                  <Tr key={row.id}>
                    <Td className="fx-cell-primary wrap-anywhere">
                      {row.name}
                      <Mono className="block">{row.url}</Mono>
                    </Td>
                    {/* An operator's row with no types hears every type; a product's own hears only what it asked for. */}
                    <Td className="wrap-anywhere">{row.types.length > 0 ? <Mono>{row.types.join(", ")}</Mono> : row.app ? "Nothing yet" : "Everything"}</Td>
                    <Td className="fit">
                      <span className="flex flex-col gap-0.5">
                        {!row.enabled ? <Badge dot>Paused</Badge>
                          : !last ? <span className="fx-hint">None this week</span>
                          : <Badge dot tone={last.status === "delivered" ? "good" : last.status === "dead" ? "bad" : "warn"}>{last.status === "delivered" ? "Delivered" : last.status === "dead" ? "Gave up" : last.attempts > 0 ? "Retrying" : "Waiting"}</Badge>}
                        {row.enabled && last && (last.status === "delivered" ? <When value={last.at} /> : <span className="fx-hint">{last.lastError ?? (last.lastStatus ? `HTTP ${last.lastStatus}` : null)}</span>)}
                      </span>
                    </Td>
                    <Td className="fit text-right fx-cell-end">
                      <ConsoleRowActions
                        label={`Actions for ${row.name}`}
                        actions={[
                          { label: row.enabled ? "Pause" : "Resume", action: setEventSubscriptionEnabledAction, fields: { subscriptionId: row.id, enabled: row.enabled ? "false" : "true" } },
                          // A suite product's own row comes back within the hour, so removing it is not offered.
                          { label: "Remove", tone: "danger", action: deleteEventSubscriptionAction, fields: { subscriptionId: row.id }, hidden: row.app !== null, confirm: `Remove ${row.name}?\n\nNothing more is sent to it.` },
                        ]}
                      />
                    </Td>
                  </Tr>
                );
              })}
            </TBody>
          </TableWrap>}
        </Card>
      )}

      <SettingsGroup title="Asking before acting">
        <div className="grid gap-6 px-4 py-5">
          <SendingOutside orgId={admin.orgId} value={waits} canChange={owner} />
          <AskingBeforeActing
            orgId={admin.orgId} value={runWithoutAsking} change={lastChange} canChange={owner}
            swift={setupApps().includes("growth")}
          />
        </div>
      </SettingsGroup>
    </div>
  );
}

const HELD: Record<RuleKind, { what: string; undo: string }> = {
  connection: { what: "Connection paused", undo: "Resume" },
  person: { what: "Person's assistants paused", undo: "Resume" },
  tool: { what: "Tool offline", undo: "Bring back" },
  cap: { what: "Tool limited", undo: "Remove" },
};

function HeldRow({ rule }: { rule: StandingRule }) {
  const { what, undo } = HELD[rule.kind];
  const where = rule.app === "management" ? "through Foxden" : `in ${appDisplayName(rule.app as AppId)}`;
  return (
    <Tr>
      <Td className="fx-cell-primary wrap-anywhere">
        <Badge tone="warn">{what}</Badge> <Mono>{rule.target}</Mono>
        <span className="fx-hint block">{where}{rule.callsPerDay === null ? "" : `, ${rule.callsPerDay.toLocaleString("en-GB")} calls a day for each person`}</span>
      </Td>
      <Td className="fit"><When value={rule.since} /></Td>
      <Td className="wrap-anywhere">{rule.reason ?? <span className="fx-hint">None given</span>}</Td>
      <Td className="fit fx-cell-end">
        <ActionForm action={setAssistantHoldAction} submitLabel={undo} submitAriaLabel={`${undo}: ${rule.target} ${where}`} size="sm" inline>
          <input type="hidden" name="kind" value={rule.kind} />
          <input type="hidden" name="app" value={rule.app} />
          <input type="hidden" name="target" value={rule.target} />
          <input type="hidden" name="held" value="false" />
        </ActionForm>
      </Td>
    </Tr>
  );
}

function JobRow({ job, owner }: { job: ScheduledJobWithOwner; owner: boolean }) {
  return (
    <Tr>
      <Td className="fx-cell-primary wrap-anywhere">
        <Mono>{job.tool}</Mono>
        {job.label && <span className="fx-hint block">{job.label}</span>}
      </Td>
      {owner && <Td className="sm:max-w-56"><Person name={job.name ?? job.email} detail={job.name ? job.email : undefined} /></Td>}
      <Td>
        {job.schedule}
        <span className="fx-hint block">{job.status === "active" ? <>Next <When value={job.nextRunAt} /></> : `Paused${job.pausedReason ? `: ${job.pausedReason}` : ""}`}</span>
      </Td>
      <Td className="fit">{job.lastOutcome ? <StatusBadge status={job.lastOutcome} /> : <span className="fx-hint">Not run yet</span>}</Td>
      <Td className="fit text-right fx-cell-end">
        <ConsoleRowActions
          label={`Actions for ${job.tool}`}
          actions={[
            { label: "Pause", action: setSuiteScheduleAction, fields: { scheduleId: job.id, action: "pause" }, hidden: job.status !== "active" },
            { label: "Cancel", tone: "danger", action: setSuiteScheduleAction, fields: { scheduleId: job.id, action: "cancel" }, confirm: `Cancel ${job.name ?? job.email}'s scheduled ${job.tool}?\n\nIt will never run again; they would have to schedule it anew.` },
          ]}
        />
      </Td>
    </Tr>
  );
}
