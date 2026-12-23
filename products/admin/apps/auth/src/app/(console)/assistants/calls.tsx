import type { ReactNode } from "react";
import Link from "next/link";
import { THead, TBody, Tr } from "@brand/react/Table";
import { buttonClass } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { Icon } from "@brand/react/icons";
import { Accordion, type AccordionItem } from "@brand/react/Navigation";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { AppLabel, appDisplayName } from "@/components/app-mark";
import { LogPager } from "@/components/log-pager";
import { ConsoleRowActions, type ConsoleRowAction } from "@/components/row-actions";
import { Card, Disclosure, Mono, TableWrap, Td, Th, When } from "@/components/ui";
import { db } from "@/db/client";
import type { PageAt } from "@/lib/keyset";
import { callPeople, pageCalls, peopleUsage, toolCounts, type PersonUsage } from "@/modules/mcp-events/insights";
import { DAILY_CAP_MAX } from "@/modules/mcp-events/holds";
import { resolveCallers } from "@/modules/mcp-events/service";
import { callApp } from "@/suite-mcp/names";
import { setAssistantHoldAction } from "../actions";
import { callsHref, pagerFilters, toFilters, type CallParams } from "./call-filters";
import { Caller, CallsToolbar, CountCell, ErrorReason, StatusBadge, UNLINKED_CALLER } from "./parts";

const TOP = 8;

type Call = Awaited<ReturnType<typeof pageCalls>>["rows"][number];

/**
 * A hold goes to the app that recorded the call, under the name it was recorded by, which is what that app
 * checks (`shouldRefuseMcpCall`). Admin's own rows are the gateway's, so a hold there is for every product.
 */
function holdActions(call: Call, who: string): ConsoleRowAction[] {
  const everywhere = call.app === "management";
  const where = everywhere ? "through Foxden" : `in ${appDisplayName(call.app as AppId)}`;
  const fields = { app: call.app, held: "true" };
  return [
    {
      label: "Pause this connection",
      tone: "danger",
      action: setAssistantHoldAction,
      fields: { ...fields, kind: "connection", target: call.keyRef },
      confirm: `Pause this connection?\n\nEvery call it makes ${where} is refused until you resume it. Their other connections keep working.`,
    },
    {
      label: "Pause this person's assistants",
      tone: "danger",
      action: setAssistantHoldAction,
      fields: { ...fields, kind: "person", target: call.identityRef },
      confirm: `Pause every assistant of ${who}?\n\nTheir calls ${where} are refused until you resume them. They can still use the products themselves.`,
    },
    {
      label: "Take this tool offline",
      tone: "danger",
      action: setAssistantHoldAction,
      fields: { ...fields, kind: "tool", target: call.tool },
      confirm: `Take ${call.tool} offline?\n\nNobody's assistant can run it ${where} until you bring it back.`,
    },
    {
      label: "Limit per day",
      tone: "danger",
      action: setAssistantHoldAction,
      fields: { ...fields, kind: "cap", target: call.tool },
      ask: {
        title: `Limit ${call.tool}`,
        description: `How often each person's assistants may run it ${where}. It replaces a limit already set.`,
        name: "callsPerDay",
        label: "Calls a day",
        max: DAILY_CAP_MAX,
      },
    },
  ];
}

/** `mcp_call_events` holds no arguments or answers: this console keeps evidence of a call, never its content. */
export async function CallLog({ params, at, owner }: { params: CallParams; at: PageAt; owner: boolean }) {
  const filters = toFilters(params);
  const [{ rows, newer, older }, tools, people, everyone] = await Promise.all([
    pageCalls(db, filters, at),
    toolCounts(db, filters),
    peopleUsage(db, filters),
    callPeople(db),
  ]);
  const callers = await resolveCallers(db, rows);
  const narrowed = Boolean(params.person || params.app || params.category || params.status || params.tool || params.identityRef);
  const pinned = [params.tool ? `Only ${params.tool}.` : null, params.identityRef ? `Only calls by ${UNLINKED_CALLER.toLowerCase()}.` : null].filter(Boolean).join(" ");

  const breakdown: AccordionItem[] = [];
  if (people.length > 0) breakdown.push({ value: "people", title: "By person", meta: people.length === 1 ? "1 person" : `${people.length} people`, content: <Folded rows={people} draw={(part) => <PeopleTable rows={part} params={params} />} /> });
  if (tools.length > 0) breakdown.push({ value: "tools", title: "By tool", meta: tools.length === 1 ? "1 tool" : `${tools.length} tools`, content: <Folded rows={tools} draw={(part) => <ToolTable rows={part} params={params} />} /> });

  return (
    <>
      <CallsToolbar params={params} people={everyone} />

      <Card
        id="calls"
        title="Calls"
        subtitle={pinned || undefined}
        actions={pinned ? <Link href={callsHref(params, { tool: undefined, identityRef: undefined })} className={buttonClass({ variant: "ghost", size: "sm" })}><Icon name="x" />Show every call</Link> : undefined}
      >
        {rows.length === 0 ? (
          <EmptyState bare filtered={narrowed}>{narrowed ? "No calls match. Clear a filter or choose a longer period." : everyone.length === 0 ? "No assistant has been at work here lately. Connect yours, and what it does is listed here." : "No calls in this period. Choose a longer one."}</EmptyState>
        ) : (
          <TableWrap stack>
            <caption>Calls, newest first</caption>
            <THead>
              <Tr>
                <Th className="fit">When</Th>
                <Th>Tool</Th>
                <Th>Who</Th>
                <Th className="fit">Outcome</Th>
                {owner && <Th className="fit"><span className="sr-only">Actions</span></Th>}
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
                      <Caller caller={caller} identityRef={row.identityRef} href={caller ? callsHref(params, { person: caller.identityId, identityRef: undefined }) : undefined} />
                    </Td>
                    <Td className="fit">
                      <span className="inline-flex flex-wrap items-center gap-2">
                        <StatusBadge status={row.status} />
                        {row.status !== "succeeded" && <span className="text-xs text-muted-fg"><ErrorReason code={row.errorCode} status={row.status} /></span>}
                      </span>
                    </Td>
                    {owner && <Td className="fit text-right fx-cell-end"><ConsoleRowActions label={`Actions for ${row.tool}`} actions={holdActions(row, caller?.name ?? caller?.email ?? "this person")} /></Td>}
                  </Tr>
                );
              })}
            </TBody>
          </TableWrap>
        )}
        <LogPager path="/assistants" filters={pagerFilters(params)} newer={newer} older={older} label="Newest first" />
      </Card>

      {breakdown.length > 0 && <Accordion type="multiple" items={breakdown} />}
    </>
  );
}

function Folded<T>({ rows, draw }: { rows: readonly T[]; draw: (rows: readonly T[]) => ReactNode }) {
  return <>
    {draw(rows.slice(0, TOP))}
    {rows.length > TOP && <Disclosure flush summary={`${rows.length - TOP} more`}>{draw(rows.slice(TOP))}</Disclosure>}
  </>;
}

function PeopleTable({ rows, params }: { rows: readonly PersonUsage[]; params: CallParams }) {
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
          <Tr key={row.key} current={Boolean(params.person) && row.caller?.identityId === params.person}>
            <Td className="max-w-64">
              <Caller
                caller={row.caller}
                identityRef={row.identityRef}
                href={callsHref(params, row.caller ? { person: row.caller.identityId, identityRef: undefined } : { identityRef: row.identityRef, app: row.app, person: undefined })}
              />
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

function ToolTable({ rows, params }: { rows: readonly Awaited<ReturnType<typeof toolCounts>>[number][]; params: CallParams }) {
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
          <Tr key={`${row.app}:${row.tool}`} current={params.tool === row.tool}>
            <Td className="fx-cell-primary">
              <div className="flex flex-wrap items-center gap-2">
                <AppLabel appId={callApp(row.app as AppId, row.tool)} className="whitespace-nowrap" />
                <Link href={callsHref(params, { tool: row.tool, app: callApp(row.app as AppId, row.tool) })} className="hover:underline"><Mono>{row.tool}</Mono></Link>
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
