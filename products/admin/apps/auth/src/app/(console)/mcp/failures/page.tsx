import Link from "next/link";
import { THead, TBody, Tr } from "@brand/react/Table";
import { buttonClass } from "@brand/react/controls";
import { Facts } from "@brand/react/Frame";
import { Icon } from "@brand/react/icons";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { EmptyState } from "@brand/react/feedback";
import { Badge, Card, Disclosure, Mono, TableWrap, Td, Th, When } from "@/components/ui";
import { WorkspaceHeader } from "@/components/workspace";
import { AppLabel } from "@/components/app-mark";
import { callApp } from "@/suite-mcp/names";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { textParam } from "@codefox/shared/list/params.ts";
import { callPeople, failureGroups, isNoteState, NOTE_STATES, standing, type FailureGroup, type NoteState } from "@/modules/mcp-events/insights";
import { callsHref, periodWords, readCallParams, toFilters } from "../call-filters";
import { CallsToolbar, ErrorReason, StatusBadge } from "../parts";
import { STATE_WORDS, StateBadge } from "./state";

export const metadata = { title: "Failed assistant calls" };
export const dynamic = "force-dynamic";

const PATH = "/mcp/failures";

/**
 * Every kind of failed or refused assistant call, one row per product, tool and error code, so a failure that
 * happened forty times is looked at once (product owner: keep failures where they can be learned from,
 * and fixed in the next round of tool work). It wears the filter bar of the call log, with where a failure stands in
 * the place the log keeps its outcome.
 *
 * Each row opens on its newest call, which shows what happened around it, the tool's record and the note the team
 * keeps on it. A kind marked fixed that fails again comes back to "To look at" on its own: a fix is a claim the calls
 * either bear out or do not.
 */
export default async function McpFailuresPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdmin();
  const raw = await searchParams;
  const params = readCallParams(raw);
  const shown = textParam(raw.state);
  const state: NoteState | "all" = isNoteState(shown) ? shown : shown === "all" ? "all" : "open";
  const [groups, everyone] = await Promise.all([failureGroups(db, toFilters(params)), callPeople(db)]);

  const by = (s: NoteState) => groups.filter((group) => standing(group) === s);
  const counts = { open: by("open").length, fixed: by("fixed").length, expected: by("expected").length };
  const listed = state === "all" ? groups : by(state);
  const withState = (value: string) => callsHref(PATH, params, {}, { state: value === "open" ? undefined : value });
  const when = periodWords(params.period);

  return (
    <div className="admin-page">
      <WorkspaceHeader
        title="Failures"
        description="Failed and refused calls, grouped by kind."
        back={{ href: "/assistants", label: "Assistants" }}
        actions={<Link href={callsHref("/mcp/activity", params)} className={buttonClass({ variant: "secondary" })}><Icon name="activity" />Assistant calls</Link>}
      />

      <CallsToolbar params={params} people={everyone} status={false} hidden={state === "open" ? {} : { state }}>
        <SegmentedLinks
          size="sm"
          label="Where it stands"
          value={state}
          href={withState}
          options={[
            { value: "open", label: `To look at (${counts.open})` },
            { value: "fixed", label: `Fixed (${counts.fixed})` },
            { value: "expected", label: `Expected (${counts.expected})` },
            { value: "all", label: "All" },
          ]}
        />
      </CallsToolbar>

      <Card title="Kinds of failure">
        {listed.length === 0 ? (
          <EmptyState bare>{state === "open" ? `Nothing to look at ${when}.` : state === "all" ? `No failed or refused calls ${when}.` : `Nothing marked ${STATE_WORDS[state].label.toLowerCase()} ${when}.`}</EmptyState>
        ) : (
          <TableWrap stack>
            <THead>
              <Tr>
                <Th>What failed</Th>
                <Th className="fit text-right">Calls</Th>
                <Th className="fit text-right fx-col-optional">People</Th>
                <Th className="fit">Where it stands</Th>
                <Th className="fit text-right">Last</Th>
              </Tr>
            </THead>
            <TBody>{listed.map((group) => <Row key={`${group.app}:${group.tool}:${group.errorCode}:${group.status}`} group={group} />)}</TBody>
          </TableWrap>
        )}
      </Card>

      <Disclosure summary="What the states mean">
        <Facts items={NOTE_STATES.map((value) => ({ key: value, label: STATE_WORDS[value].label, value: STATE_WORDS[value].hint }))} />
      </Disclosure>
    </div>
  );
}

function Row({ group }: { group: FailureGroup }) {
  const note = group.note?.note;
  return (
    <Tr>
      <Td className="fx-cell-primary w-full">
        <Link href={`/mcp/activity/${group.latestId}`} className="block hover:underline">
          <span className="flex flex-wrap items-center gap-2">
            <AppLabel appId={callApp(group.app, group.tool)} className="whitespace-nowrap" />
            <Mono>{group.tool}</Mono>
          </span>
          <span className="fx-hint mt-1 flex flex-wrap items-center gap-2">
            <StatusBadge status={group.status} />
            <ErrorReason code={group.errorCode || null} status={group.status} />
            {note ? <span>{note.length > 90 ? `${note.slice(0, 90)}…` : note}</span> : null}
          </span>
        </Link>
      </Td>
      <Td className="fx-num">{group.count.toLocaleString("en-GB")}</Td>
      <Td className="fx-num fx-col-optional">{group.callers.toLocaleString("en-GB")}</Td>
      <Td className="fit">
        {group.cameBack ? <Badge dot tone="bad">Came back</Badge> : <StateBadge state={standing(group)} />}
      </Td>
      <Td className="fit text-right fx-cell-end"><When value={group.lastAt} /></Td>
    </Tr>
  );
}
