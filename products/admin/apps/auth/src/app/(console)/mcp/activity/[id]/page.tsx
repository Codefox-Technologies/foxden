import Link from "next/link";
import { notFound } from "next/navigation";
import { THead, TBody, Tr } from "@brand/react/Table";
import { KeyFacts } from "@brand/react/Frame";
import { Segmented } from "@brand/react/Filter";
import { Accordion, type AccordionItem } from "@brand/react/Navigation";
import { Textarea } from "@brand/react/inputs";
import { buttonClass } from "@brand/react/controls";
import { Icon } from "@brand/react/icons";
import { ActionForm } from "@/components/action-form";
import { AppLabel } from "@/components/app-mark";
import { callApp } from "@/suite-mcp/names";
import { Badge, Card, Field, Mono, TableWrap, Td, Th, When } from "@/components/ui";
import { WorkspaceHeader } from "@/components/workspace";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { CATEGORY_LABEL, toolCategory } from "@/lib/tool-categories";
import { resolveCallers } from "@/modules/mcp-events/service";
import { CONTEXT_MINUTES, NOTE_MAX, callById, callNeighbours, failureNote, sameErrorElsewhere, toolRecord } from "@/modules/mcp-events/insights";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { formatBytes } from "@codefox/shared/format/index.ts";
import { hrefWith } from "@codefox/shared/list/params.ts";
import { saveMcpFailureNoteAction } from "../../../actions";
import { Caller, CountCell, ErrorReason, StatusBadge, UNLINKED_CALLER, errorPhrase, successRate } from "../../parts";
import { STATE_WORDS, StateBadge } from "../../failures/state";

export const metadata = { title: "Assistant call" };
export const dynamic = "force-dynamic";

/**
 * One call: who made it, where, when and how it ended, then, for a call that did not succeed, the note the team
 * keeps on that kind of failure. What the same caller did in the minutes either side (what the assistant was
 * trying, and what it tried next), the tool's own record, where the same error turned up and the request itself sit
 * in closed rows under it, each saying in its heading what it holds: they are what a person opens to trace a
 * call, not what every visit needs.
 *
 * Nothing here is the call's content: `mcp_call_events` holds none, by rule. The context is the shape of the work
 * around the call, which is usually enough to see whether a tool's description misled the model, an argument was
 * the wrong type, or a product refused what it should have.
 */
export default async function McpCallPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const call = await callById(db, id);
  if (!call) notFound();

  const callers = await resolveCallers(db, [call]);
  const caller = callers.get(`${call.app}:${call.identityRef}`);
  const failed = call.status !== "succeeded";
  const key = { app: call.app, tool: call.tool, errorCode: call.errorCode ?? "" };
  const [neighbours, record, elsewhere, note] = await Promise.all([
    callNeighbours(db, call, caller),
    toolRecord(db, call.app, call.tool),
    sameErrorElsewhere(db, call),
    failed ? failureNote(db, key) : null,
  ]);
  const neighbourCallers = await resolveCallers(db, neighbours);
  const rate = successRate(record);
  const took = call.finishedAt.getTime() - call.startedAt.getTime();
  const around = neighbours.length - 1;

  // What a person opens to trace a call, each folded with what it holds in its heading: the rest of the page is the summary.
  const detail: AccordionItem[] = [
    {
      value: "around",
      title: "Around this call",
      meta: around > 0 ? `${around} other ${around === 1 ? "call" : "calls"}` : "None",
      content: around <= 0 ? (
        <p className="fx-hint">No other calls in {CONTEXT_MINUTES} minutes either side. This one stood alone.</p>
      ) : (
        <div className="grid gap-3">
          <p className="fx-hint">What {caller ? caller.name ?? caller.email : "the same caller"} did {CONTEXT_MINUTES} minutes either side, in every product.</p>
          <TableWrap stack narrow>
            <THead>
              <Tr>
                <Th className="fit">When</Th>
                <Th>Tool</Th>
                <Th className="fit">Outcome</Th>
              </Tr>
            </THead>
            <TBody>
              {neighbours.map((row) => (
                <Tr key={row.id} className={row.id === call.id ? "row-current" : undefined}>
                  <Td className="fit"><When value={row.startedAt} /></Td>
                  <Td className="fx-cell-primary">
                    <span className="flex flex-wrap items-center gap-2">
                      <AppLabel appId={callApp(row.app as AppId, row.tool)} className="whitespace-nowrap" />
                      {row.id === call.id ? <Mono>{row.tool}</Mono> : <Link href={`/mcp/activity/${row.id}`} className="hover:underline"><Mono>{row.tool}</Mono></Link>}
                      {row.id === call.id && <Badge tone="brand">This call</Badge>}
                      {!neighbourCallers.has(`${row.app}:${row.identityRef}`) && row.app !== call.app && <span className="fx-hint" title={row.identityRef}>as {UNLINKED_CALLER.toLowerCase()}</span>}
                    </span>
                  </Td>
                  <Td className="fit">
                    <span className="inline-flex items-center gap-2">
                      <StatusBadge status={row.status} />
                      {row.status !== "succeeded" && <span className="text-xs text-muted-fg"><ErrorReason code={row.errorCode} status={row.status} /></span>}
                    </span>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </TableWrap>
        </div>
      ),
    },
    {
      value: "record",
      title: "This tool's record",
      meta: `${record.total.toLocaleString("en-GB")} ${record.total === 1 ? "call" : "calls"} in ${record.days} days${rate === null ? "" : `, ${rate}% finished well`}`,
      content: (
        <div className="grid gap-3">
          <KeyFacts
            columns={2}
            items={[
              { key: "calls", label: "Calls", value: record.total.toLocaleString("en-GB"), sub: `${record.callers} ${record.callers === 1 ? "caller" : "callers"}` },
              { key: "rate", label: "Finished well", value: rate === null ? "None yet" : `${rate}%`, tone: rate !== null && rate < 90 ? "attention" : undefined },
            ]}
          />
          {record.codes.length > 0 && (
            <TableWrap narrow>
              <THead>
                <Tr>
                  <Th>How it went wrong</Th>
                  <Th className="fit text-right">Calls</Th>
                  <Th className="fit text-right">Last</Th>
                </Tr>
              </THead>
              <TBody>
                {record.codes.map((row) => (
                  <Tr key={`${row.status}:${row.errorCode}`}>
                    <Td>
                      <span className="inline-flex flex-wrap items-center gap-2">
                        <StatusBadge status={row.status} />
                        <span className="text-xs text-muted-fg"><ErrorReason code={row.errorCode || null} status={row.status} /></span>
                      </span>
                    </Td>
                    <Td className="fx-num"><CountCell value={row.count} /></Td>
                    <Td className="fit text-right"><When value={row.lastAt} /></Td>
                  </Tr>
                ))}
              </TBody>
            </TableWrap>
          )}
        </div>
      ),
    },
  ];
  if (call.errorCode) {
    detail.push({
      value: "elsewhere",
      title: "The same error elsewhere",
      meta: elsewhere.length === 0 ? "Only this tool" : `${elsewhere.length} other ${elsewhere.length === 1 ? "tool" : "tools"}`,
      content: elsewhere.length === 0 ? (
        <p className="fx-hint">Only this tool ended this way in 30 days.</p>
      ) : (
        <div className="grid gap-3">
          <p className="fx-hint">Other tools that ended the same way ({errorPhrase(call.errorCode, call.status).toLowerCase()}) in 30 days. A code across many tools is rarely one tool&apos;s fault.</p>
          <TableWrap narrow>
            <THead>
              <Tr>
                <Th>Tool</Th>
                <Th className="fit text-right">Calls</Th>
                <Th className="fit text-right">Last</Th>
              </Tr>
            </THead>
            <TBody>
              {elsewhere.map((row) => (
                <Tr key={`${row.app}:${row.tool}`}>
                  <Td>
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <AppLabel appId={callApp(row.app as AppId, row.tool)} className="whitespace-nowrap" />
                      <Link href={hrefWith("/mcp/activity", { app: callApp(row.app as AppId, row.tool), tool: row.tool, status: "failed", period: "30d" })} className="hover:underline"><Mono>{row.tool}</Mono></Link>
                    </span>
                  </Td>
                  <Td className="fx-num">{row.count.toLocaleString("en-GB")}</Td>
                  <Td className="fit text-right"><When value={row.lastAt} /></Td>
                </Tr>
              ))}
            </TBody>
          </TableWrap>
        </div>
      ),
    });
  }
  detail.push({
    value: "request",
    title: "The request",
    meta: `${formatBytes(call.bytesIn)} in, ${formatBytes(call.bytesOut)} out`,
    content: (
      <KeyFacts
        columns={2}
        items={[
          { key: "size", label: "Size", value: `${formatBytes(call.bytesIn)} in, ${formatBytes(call.bytesOut)} out` },
          { key: "request", label: "Request id", value: <Mono className="text-xs">{call.requestId}</Mono>, mono: true },
        ]}
      />
    ),
  });

  return (
    <div className="admin-page">
      <WorkspaceHeader
        title={call.tool}
        description={failed ? "A call that did not succeed." : "One assistant call."}
        back={{ href: "/mcp/activity", label: "Assistant calls" }}
        actions={failed ? <Link href="/mcp/failures" className={buttonClass({ variant: "secondary" })}><Icon name="alert" />Failures</Link> : undefined}
        state={<StatusBadge status={call.status} />}
      />

      <Card>
        <div className="px-4 py-4">
          <KeyFacts
            columns={4}
            items={[
              { key: "who", label: "Who", value: <Caller caller={caller} identityRef={call.identityRef} href={caller ? hrefWith("/mcp/activity", { person: caller.identityId }) : undefined} /> },
              { key: "where", label: "Where", value: <AppLabel appId={callApp(call.app as AppId, call.tool)} />, sub: CATEGORY_LABEL[toolCategory(call.tool)] },
              { key: "when", label: "When", value: <When value={call.startedAt} />, sub: took >= 0 ? `took ${took < 1000 ? `${took} ms` : `${(took / 1000).toFixed(1)} s`}` : undefined },
              { key: "outcome", label: failed ? "What went wrong" : "Outcome", value: failed ? errorPhrase(call.errorCode, call.status) : "Finished", sub: failed && call.errorCode ? <Mono>{call.errorCode}</Mono> : undefined },
            ]}
          />
        </div>
      </Card>

      {failed && (
        <Card
          title="What we learned"
          subtitle={`One note covers every ${call.tool} call that ends this way (${errorPhrase(call.errorCode, call.status).toLowerCase()}). Write the cause and the fix, never what a call said.`}
          actions={note ? <StateBadge state={note.state} /> : <Badge dot tone="warn">Not noted yet</Badge>}
        >
          <div className="px-4 py-5">
            <ActionForm action={saveMcpFailureNoteAction} submitLabel="Save note" tone="primary">
              <input type="hidden" name="app" value={call.app} />
              <input type="hidden" name="tool" value={call.tool} />
              <input type="hidden" name="errorCode" value={call.errorCode ?? ""} />
              <div className="grid max-w-3xl gap-5">
                <div className="grid content-start justify-items-start gap-2">
                  <span className="fx-label" aria-hidden="true">Where it stands</span>
                  <Segmented
                    label="Where it stands"
                    name="state"
                    defaultValue={note?.state ?? "open"}
                    options={(["open", "fixed", "expected"] as const).map((value) => ({ value, label: STATE_WORDS[value].label }))}
                  />
                </div>
                <Field label="Note" hint={note ? `Last saved by ${note.updatedByName ?? "someone since removed"}.` : "For the next person, or the next round of tool work."}>
                  <Textarea name="note" defaultValue={note?.note ?? ""} rows={4} autoGrow maxLength={NOTE_MAX} showCount placeholder="For example: the model passed a date as text; the tool's description now names the format." />
                </Field>
              </div>
            </ActionForm>
          </div>
        </Card>
      )}

      <Accordion type="multiple" items={detail} />
    </div>
  );
}
