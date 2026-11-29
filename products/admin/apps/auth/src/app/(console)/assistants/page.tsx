import Link from "next/link";
import { SettingsGroup } from "@brand/react/Frame";
import { buttonClass, Chip } from "@brand/react/controls";
import { Icon } from "@brand/react/icons";
import { SettingLink, WorkspaceHeader } from "@/components/workspace";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { failureGroups, standing, toolCounts } from "@/modules/mcp-events/insights";
import { suiteRunWithoutAsking } from "@/modules/orgs/service";
import { listSubscriptions } from "@/modules/suite-events/service";
import { listAllSchedules } from "@/modules/suite-schedules/service";
import { callsHref, toFilters, type CallParams } from "../mcp/call-filters";
import { AskingBeforeActing, lastAskingChange } from "./asking";

export const metadata = { title: "Assistants" };
export const dynamic = "force-dynamic";

const number = (n: number) => n.toLocaleString("en-GB");
const count = (n: number, one: string, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;

/** What a figure says when its read failed: never 0, which would claim nothing happened. */
const UNREAD = "Could not read";

/** A read that answers null instead of throwing, so one failed figure is drawn as unread and the page still loads. */
async function orNull<T>(what: string, read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    console.error(`[assistants] could not read ${what}`, error);
    return null;
  }
}

/** The one window every call figure on this page reads, and the one the pages it links to open on. */
const WINDOW: CallParams = { period: "24h" };

/**
 * Assistants on one page (product owner): one list that leads to every longer page (every call, the
 * failures, the rules, what is scheduled, where events are sent), each row carrying its live count, then the one
 * switch that decides whether assistants ask before acting. Each page in the list leads back here.
 *
 * Trouble shows once, on the Failures row. Every call figure reads `mcp_call_events` through the same query and the
 * same 24-hour window as the Calls and Failures pages opened at `?period=24h`, which is where each row links, so the
 * numbers here are the numbers there. A figure whose read failed says "Could not read", never 0.
 */
export default async function AssistantsPage() {
  const admin = await requireAdmin();
  const owner = admin.role === "owner";
  const [tools, failures, jobs, destinations, runWithoutAsking, lastChange] = await Promise.all([
    orNull("tool counts", toolCounts(db, toFilters(WINDOW))),
    orNull("failures", failureGroups(db, toFilters(WINDOW))),
    orNull("schedules", listAllSchedules(db, owner ? {} : { identityId: admin.identityId })),
    owner ? orNull("event destinations", listSubscriptions(db)) : Promise.resolve([]),
    suiteRunWithoutAsking(db, admin.orgId),
    lastAskingChange(db, admin.orgId).catch(() => undefined),
  ]);
  const totals = tools?.reduce((sum, row) => ({ total: sum.total + row.total, failed: sum.failed + row.failed, refused: sum.refused + row.refused }), { total: 0, failed: 0, refused: 0 }) ?? null;
  const active = jobs?.filter((job) => job.status === "active").length ?? null;
  const paused = jobs?.filter((job) => job.status === "paused").length ?? 0;
  const sending = destinations?.filter((row) => row.enabled).length ?? null;
  const toLookAt = failures?.filter((group) => standing(group) === "open").length ?? null;
  const callsLink = callsHref("/mcp/activity", WINDOW);
  const failuresLink = callsHref("/mcp/failures", WINDOW);

  return (
    <div className="admin-page">
      <WorkspaceHeader
        title="Assistants"
        description="What assistants did, and what they may do."
        actions={<Link href="/connections" className={buttonClass({ variant: "primary" })}><Icon name="plug" />Connect your assistant</Link>}
      />

      <SettingsGroup>
        <SettingLink href={callsLink} icon="activity" title="Calls" description="Who used which tool, and how it ended." trailing={<Chip tone="neutral">{totals ? `${count(totals.total, "call")} in 24 hours` : UNREAD}</Chip>} />
        <SettingLink
          href={failuresLink}
          icon="alert"
          title="Failures"
          description="Failed and refused calls, grouped by kind."
          trailing={<Chip tone={toLookAt ? "warning" : "neutral"}>{toLookAt === null ? UNREAD : toLookAt > 0 ? `${toLookAt} to look at` : "Nothing to look at"}</Chip>}
        />
        {owner && <SettingLink href="/mcp/controls" icon="shield" title="Rules" description="Pause an assistant or a tool, or set a daily limit." />}
        <SettingLink href="/mcp/scheduled" icon="calendar" title="Scheduled" description="Work assistants run later or on a repeat." trailing={<Chip tone="neutral">{active === null ? UNREAD : jobs!.length === 0 ? "None" : `${number(active)} active${paused > 0 ? `, ${number(paused)} paused` : ""}`}</Chip>} />
        {owner && <SettingLink href="/events" icon="webhook" title="Events" description="Tell another system when something happens." trailing={<Chip tone="neutral">{sending === null ? UNREAD : sending === 0 ? "Not sending" : count(sending, "destination")}</Chip>} />}
      </SettingsGroup>

      <SettingsGroup title="Asking before acting">
        <div className="px-4 py-5">
          <AskingBeforeActing orgId={admin.orgId} value={runWithoutAsking} change={lastChange} canChange={owner} />
        </div>
      </SettingsGroup>
    </div>
  );
}
