import Link from "next/link";
import { THead, TBody, Tr } from "@brand/react/Table";
import { buttonClass } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { Icon } from "@brand/react/icons";
import { Accordion, type AccordionItem } from "@brand/react/Navigation";
import { Bar, Card, Disclosure, Mono, TableWrap, Td, Th, When } from "@/components/ui";
import { LogPager } from "@/components/log-pager";
import { WorkspaceHeader } from "@/components/workspace";
import { AppLabel } from "@/components/app-mark";
import { callApp } from "@/suite-mcp/names";
import { db } from "@/db/client";
import { pageAt } from "@/lib/keyset";
import { requireAdmin } from "@/lib/session";
import { CATEGORY_LABEL, type ToolCategory } from "@/lib/tool-categories";
import { resolveCallers } from "@/modules/mcp-events/service";
import { callPeople, categoryCounts, failureGroups, pageCalls, peopleUsage, standing, toolCounts, type PersonUsage } from "@/modules/mcp-events/insights";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { callsHref, pagerFilters, readCallParams, toFilters, type CallParams } from "../call-filters";
import { Caller, CallsToolbar, CountCell, ErrorReason, StatusBadge, UNLINKED_CALLER } from "../parts";

export const metadata = { title: "Assistant calls" };
export const dynamic = "force-dynamic";

const PATH = "/mcp/activity";
/** How many rows the people and tools tables show before they fold the rest. */
const TOP = 8;

/**
 * Every call a connected assistant made, under one set of filters: who (a person, across every product they are
 * linked in), where (the app), what kind of tool, how it ended and when. The log comes first, newest first; who is
 * using the tools, what kind and the tools themselves sit under it, each folded until asked for. Choosing a person,
 * a kind or a tool narrows the log to it.
 *
 * Every figure reads `mcp_call_events`, which holds no arguments or answers by rule: this console keeps evidence of
 * a call, never its content. A call opens on a page of its own with what happened around it.
 */
export default async function McpActivityPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdmin();
  const raw = await searchParams;
  const params = readCallParams(raw);
  const filters = toFilters(params);

  const [{ rows, newer, older }, tools, categories, people, everyone, failures] = await Promise.all([
    pageCalls(db, filters, pageAt(raw)),
    toolCounts(db, filters),
    categoryCounts(db, filters),
    peopleUsage(db, filters),
    callPeople(db),
    failureGroups(db, { ...filters, status: undefined }),
  ]);
  const callers = await resolveCallers(db, rows);
  const open = failures.filter((group) => standing(group) === "open").length;
  const narrowed = Boolean(params.person || params.app || params.category || params.status || params.tool || params.identityRef);
  // A tool or a caller is chosen from a row below, so nothing in the filter bar says so: the card does, and clears it.
  const pinned = [params.tool ? `Only ${params.tool}.` : null, params.identityRef ? `Only calls by ${UNLINKED_CALLER.toLowerCase()}.` : null].filter(Boolean).join(" ");
  const pins = [params.tool ? "tool" : null, params.identityRef ? "caller" : null].filter(Boolean).join(" and ");

  // Who is using the tools, what kind and the tools themselves: folded, each one a way to narrow the log above.
  const breakdown: AccordionItem[] = [];
  if (people.length > 0) {
    breakdown.push({
      value: "people",
      title: "People",
      meta: people.length === 1 ? "1 person" : `${people.length} people`,
      content: (
        <>
          <PeopleTable rows={people.slice(0, TOP)} params={params} />
          {people.length > TOP && (
            <Disclosure flush summary={`${people.length - TOP} more`}>
              <PeopleTable rows={people.slice(TOP)} params={params} />
            </Disclosure>
          )}
        </>
      ),
    });
  }
  if (categories.length > 0) {
    breakdown.push({ value: "kinds", title: "Kinds of tools", meta: categories.length === 1 ? "1 kind" : `${categories.length} kinds`, content: <CategoryTable rows={categories} params={params} /> });
  }
  if (tools.length > 0) {
    breakdown.push({
      value: "tools",
      title: "Tools",
      meta: tools.length === 1 ? "1 tool" : `${tools.length} tools`,
      content: (
        <>
          <ToolTable rows={tools.slice(0, TOP)} params={params} />
          {tools.length > TOP && (
            <Disclosure flush summary={`${tools.length - TOP} more`}>
              <ToolTable rows={tools.slice(TOP)} params={params} />
            </Disclosure>
          )}
        </>
      ),
    });
  }

  return (
    <div className="admin-page">
      <WorkspaceHeader
        title="Assistant calls"
        description="Who used which tools, and how each ended."
        back={{ href: "/assistants", label: "Assistants" }}
        actions={
          <Link href={callsHref("/mcp/failures", { ...params, status: undefined })} className={buttonClass({ variant: open > 0 ? "primary" : "secondary" })}>
            <Icon name="alert" />
            {open > 0 ? `${open} to look at` : "Failures"}
          </Link>
        }
      />

      <CallsToolbar params={params} people={everyone} />

      <Card
        title="Calls"
        subtitle={pinned || undefined}
        actions={pins ? <Link href={callsHref(PATH, params, { tool: undefined, identityRef: undefined })} className={buttonClass({ variant: "ghost", size: "sm" })}><Icon name="x" />{`Clear ${pins}`}</Link> : undefined}
      >
        {rows.length === 0 ? (
          <EmptyState bare filtered={narrowed}>{narrowed ? "No calls match. Clear a filter or choose a longer period." : "No calls in this period. Choose a longer one."}</EmptyState>
        ) : (
          <TableWrap stack>
            <THead>
              <Tr>
                <Th className="fit">When</Th>
                <Th>Tool</Th>
                <Th>Who</Th>
                <Th className="fit">Outcome</Th>
              </Tr>
            </THead>
            <TBody>
              {rows.map((row) => {
                const caller = callers.get(`${row.app}:${row.identityRef}`);
                return (
                  <Tr key={row.id}>
                    <Td className="fit"><When value={row.startedAt} /></Td>
                    <Td className="fx-cell-primary">
                      <div className="flex flex-wrap items-center gap-2">
                        <AppLabel appId={callApp(row.app as AppId, row.tool)} className="whitespace-nowrap" />
                        <Mono>{row.tool}</Mono>
                      </div>
                    </Td>
                    <Td className="max-w-72">
                      <Caller caller={caller} identityRef={row.identityRef} href={caller ? callsHref(PATH, params, { person: caller.identityId, identityRef: undefined }) : undefined} />
                    </Td>
                    <Td className="fit">
                      <Link href={`${PATH}/${row.id}`} className="inline-flex flex-wrap items-center gap-2 hover:underline" title="What happened around this call">
                        <StatusBadge status={row.status} />
                        {row.status !== "succeeded" && <span className="text-xs text-muted-fg"><ErrorReason code={row.errorCode} status={row.status} /></span>}
                      </Link>
                    </Td>
                  </Tr>
                );
              })}
            </TBody>
          </TableWrap>
        )}
        <LogPager path={PATH} filters={pagerFilters(params)} newer={newer} older={older} label="Newest first" />
      </Card>

      {breakdown.length > 0 && <Accordion type="multiple" items={breakdown} />}
    </div>
  );
}

function PeopleTable({ rows, params }: { rows: PersonUsage[]; params: CallParams }) {
  return (
    <TableWrap narrow>
      <THead>
        <Tr>
          <Th>Person</Th>
          <Th className="fit text-right">Calls</Th>
          <Th className="fit text-right">Failed</Th>
          <Th className="fit text-right fx-col-optional">Last call</Th>
        </Tr>
      </THead>
      <TBody>
        {rows.map((row) => (
          <Tr key={row.key} className={params.person && row.caller?.identityId === params.person ? "row-current" : undefined}>
            <Td className="max-w-64">
              <Caller
                caller={row.caller}
                identityRef={row.identityRef}
                href={callsHref(PATH, params, row.caller ? { person: row.caller.identityId, identityRef: undefined } : { identityRef: row.identityRef, app: row.app, person: undefined })}
              />
              <span className="fx-hint block">{row.tools === 1 ? "1 tool" : `${row.tools} tools`}</span>
            </Td>
            <Td className="fx-num">{row.total.toLocaleString("en-GB")}</Td>
            <Td className="fx-num"><CountCell value={row.failed + row.refused} tone={row.failed > 0 ? "bad" : "warn"} /></Td>
            <Td className="fit text-right fx-col-optional"><When value={row.lastAt} /></Td>
          </Tr>
        ))}
      </TBody>
    </TableWrap>
  );
}

function CategoryTable({ rows, params }: { rows: { category: ToolCategory; total: number; failed: number; refused: number }[]; params: CallParams }) {
  const most = Math.max(...rows.map((row) => row.total));
  return (
    <TableWrap narrow>
      <THead>
        <Tr>
          <Th>Kind</Th>
          <Th className="fit text-right">Calls</Th>
          <Th className="fit text-right">Failed</Th>
        </Tr>
      </THead>
      <TBody>
        {rows.map((row) => (
          <Tr key={row.category} className={params.category === row.category ? "row-current" : undefined}>
            <Td>
              <Link href={callsHref(PATH, params, { category: params.category === row.category ? undefined : row.category })} className="font-medium text-fg hover:underline">
                {CATEGORY_LABEL[row.category]}
              </Link>
              <div className="mt-1.5"><Bar value={row.total} max={most} tone={row.failed > 0 && row.failed / row.total > 0.1 ? "warn" : "brand"} /></div>
            </Td>
            <Td className="fx-num">{row.total.toLocaleString("en-GB")}</Td>
            <Td className="fx-num"><CountCell value={row.failed + row.refused} tone={row.failed > 0 ? "bad" : "warn"} /></Td>
          </Tr>
        ))}
      </TBody>
    </TableWrap>
  );
}

function ToolTable({ rows, params }: { rows: Awaited<ReturnType<typeof toolCounts>>; params: CallParams }) {
  return (
    <TableWrap narrow>
      <THead>
        <Tr>
          <Th>Tool</Th>
          <Th className="fit text-right">Calls</Th>
          <Th className="fit text-right">Failed</Th>
          <Th className="fit text-right">Refused</Th>
        </Tr>
      </THead>
      <TBody>
        {rows.map((row) => (
          <Tr key={`${row.app}:${row.tool}`} className={params.tool === row.tool ? "row-current" : undefined}>
            <Td className="fx-cell-primary">
              <div className="flex flex-wrap items-center gap-2">
                <AppLabel appId={callApp(row.app as AppId, row.tool)} className="whitespace-nowrap" />
                <Link href={callsHref(PATH, params, { tool: params.tool === row.tool ? undefined : row.tool, app: callApp(row.app as AppId, row.tool) })} className="hover:underline"><Mono>{row.tool}</Mono></Link>
              </div>
            </Td>
            <Td className="fx-num">{row.total.toLocaleString("en-GB")}</Td>
            <Td className="fx-num"><CountCell value={row.failed} tone="bad" /></Td>
            <Td className="fx-num"><CountCell value={row.refused} tone="warn" /></Td>
          </Tr>
        ))}
      </TBody>
    </TableWrap>
  );
}
