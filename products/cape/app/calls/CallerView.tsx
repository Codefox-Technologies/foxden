"use client";

import NextLink from "next/link";
import { type CSSProperties, useMemo } from "react";
import type { CallerContact, CallerHistory, CallerHistoryRow } from "@/lib/calls/caller-history";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Button, Card, Chip, buttonClass } from "@/packages/brand/react/controls";
import { FactsStrip } from "@/packages/brand/react/FactsStrip";
import { PageHeader } from "@/packages/brand/react/feedback";
import { HeadBand } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { List, ListItem } from "@/packages/brand/react/List";
import { Dot, type DotTone } from "@/packages/brand/react/Marks";
import { Alert } from "@/packages/brand/react/Notice";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import { EmptyState, LoadFailed, NotFoundState } from "../components/States";
import { useCalls } from "./useCalls";
import { durationLabel, recordingLabel } from "./types";
import { callerWord, unservedWords } from "./caller-links";
import { agentsLabel } from "./recording-marks";
import { monthTape } from "./caller-tape";
import { OutcomeChip, RecordingChip } from "./chips";
import { CallerSkeleton } from "./Skeletons";
import styles from "./Calls.module.css";
import tape from "./Caller.module.css";

const kindNames: Record<CallerContact, string> = { answered: "Answered", missed: "Missed", voicemail: "Voicemail", live: "Live now", unanswered: "We called · no answer", unknown: "Not known" };
const why: Record<Exclude<CallerHistory["lookup"], "ok">, { title: string; body: string }> = {
  withheld: { title: "Number withheld", body: "The caller hid their number, so Cape cannot link this call to any other. Each call from a withheld number stands alone." },
  unrecognised: { title: "Not a number Cape can read", body: "The network sent something that is not a phone number, so there is no history to look up." },
  "not-indexed": { title: "Not looked up yet", body: "Cape is still indexing caller numbers after an update. Refresh in a minute: this caller's earlier calls are not lost." },
  "no-number": { title: "No caller number", body: "No caller number was recorded for this call, so there is no history to look up." },
};
const day = (iso: string, year = true) => new Date(iso).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}) });
const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** A contact's mark, the calls list's: answered a plain dot, a contact nobody took a ring (a voicemail filled, it left
 *  something), live lit. Never colour alone — the legend and every row say it in words. */
const marks: Record<CallerContact, { tone: DotTone; hollow?: boolean }> = { answered: { tone: "neutral" }, missed: { tone: "attention", hollow: true },
  voicemail: { tone: "attention" }, live: { tone: "success" }, unanswered: { tone: "neutral", hollow: true }, unknown: { tone: "neutral", hollow: true } };
function Block({ contact, anchor, title }: { contact: CallerContact; anchor?: boolean; title?: string }) {
  return <Dot {...marks[contact]} data-kind={contact} data-anchor={anchor || undefined} title={title} />;
}

function Row({ row, anchor }: { row: CallerHistoryRow; anchor: boolean }) {
  const outcome = row.contact === "live" ? <Dot tone="success">Live</Dot>
    : row.outcome && unservedWords[row.outcome] ? <Chip size="sm" tone="quiet">{unservedWords[row.outcome]}</Chip>
    : <OutcomeChip outcome={row.outcome} label={row.outcomeLabel} />;
  const recording = !row.recording ? <span className={styles.muted}>No recording</span>
    : row.recording.playable && row.recording.segmentId ? <RecordingChip recording={{ segmentId: row.recording.segmentId, importState: row.recording.importState, durationMs: null }} />
    : <span className={styles.muted} title={row.recording.importState === "quarantined" ? "Held for review: only a manager can play it."
      : "Only a lead, a manager or the agent on the call can play it."}>{row.recording.importState === "imported" || row.recording.importState === "attribution_suspect" ? "Recorded · not yours to play" : recordingLabel({ segmentId: "", importState: row.recording.importState, durationMs: null })}</span>;
  const who = `${row.direction === "outbound" ? "Outbound · " : ""}${row.lineLabel || "Unlabelled number"} · ${row.agentNames.length ? agentsLabel(row.agentNames) : row.contact === "live" ? "Waiting" : "No agent"}${row.durationMs !== null && row.contact === "answered" ? ` · ${durationLabel(row.durationMs)}` : ""}`;
  const link = row.viewable ? { href: `/calls/${encodeURIComponent(row.interactionId)}`, "aria-label": `Open the call of ${day(row.startedAt)}, ${time(row.startedAt)}` } : {};
  return <ListItem {...(link as { href: string })} lead={<Block contact={row.contact} />} title={`${time(row.startedAt)} · ${day(row.startedAt)}`} current={anchor} wrap
    sub={<>{who}{row.note && <span className={tape.note}>“{row.note}”</span>}</>}
    meta={<span className={styles.chips}>{outcome}{anchor && <Chip size="sm" tone="quiet">This call</Chip>}</span>} trail={recording} />;
}

/**
 * The caller page (plan 02 P2): everything Cape knows about the number behind
 * one call, on that call's client — the number, the totals, the open work, a
 * tape of every contact by month, and the contacts themselves, newest first.
 * Addressed by the call (`/calls/<id>/caller`): no phone number in any URL.
 */
export default function CallerView({ id }: { id: string }) {
  const { data, error, status, retry } = useCalls<CallerHistory>(`/api/calls/${encodeURIComponent(id)}/caller`);
  const months = useMemo(() => data?.lookup === "ok" ? monthTape(data.recent) : [], [data]);
  const tallest = Math.max(1, ...months.map(m => m.contacts.length));
  const anchorRow = data?.recent.find(r => r.interactionId === id);
  const back = anchorRow?.viewable ? { href: `/calls/${encodeURIComponent(id)}`, label: "The call" } : { href: "/worklist", label: "Worklist" };
  const t = data?.totals;
  const latest = data?.recent[0];
  const ok = data?.lookup === "ok";
  return <main className={styles.page}>
    <HeadBand composition="record" maxWidth="1180px">
      <PageHeader back={back} title={data ? data.number.display ?? callerWord(data.number.class) : "Caller history"}
        description={data ? [data.anchor.clientLabel, t?.firstSeen ? `First called ${day(t.firstSeen)}` : null, ok ? (t!.contacts === 1 ? "One call" : `${t!.contacts} calls`) : null].filter(Boolean).join(" · ")
          : !error ? <Skeleton width={280} height={15} style={{ maxWidth: "100%", display: "inline-block", verticalAlign: "middle" }} /> : undefined}
        actions={<Button size="sm" onClick={retry}><Icon name="refresh-cw" />Refresh history</Button>} />
      {ok && <section aria-label="Caller summary"><FactsStrip items={[
        { key: "calls", label: "Calls", value: t!.contacts, figure: true },
        { key: "answered", label: "Answered", value: t!.answered, figure: true },
        { key: "missed", label: "Missed", value: t!.missed, figure: true, sub: t!.voicemails ? `${t!.voicemails} voicemail${t!.voicemails === 1 ? "" : "s"}` : undefined },
        { key: "latest", label: "Latest call", value: latest ? time(latest.startedAt) : "—", sub: latest ? day(latest.startedAt, false) : undefined },
      ]} /></section>}
    </HeadBand>
    <div className="cape-page">
      {error ? (status === 404 ? <NotFoundState title="That call isn’t here" message="This call was not found. It may have been removed, or the link is mistyped." back={{ href: "/calls", label: "All calls" }} />
          : <LoadFailed message={error} onRetry={status === 401 || status === 403 ? undefined : retry} />)
        : !data ? <CallerSkeleton />
        : data.lookup !== "ok" ? <EmptyState title={why[data.lookup].title} hint={why[data.lookup].body} />
        : <div className={styles.stack}>
          {data.incomplete && <Alert size="sm">Some earlier calls are still being indexed after an update, so this history may be missing a few. Refresh in a minute.</Alert>}
          {data.openWork.length > 0 && <Card role="region" aria-label="Waiting in the worklist">
            <CardHeader glyph={<Icon name="inbox" />} title="Waiting in the worklist" actions={<NextLink className={buttonClass({ size: "sm" })} href="/worklist">Open worklist</NextLink>} />
            <List variant="dense">{data.openWork.slice(0, 3).map(w => <ListItem key={w.itemId} title={`${w.kind === "voicemail" ? "Voicemail" : "Missed call"} waiting`}
              sub={`${day(w.createdAt, false)}, ${time(w.createdAt)}`} meta={w.claimedBy ? `${w.claimedBy} claimed it` : "Unclaimed"} />)}
              {t!.openWork > 3 && <ListItem title={`and ${t!.openWork - 3} more from this number`} />}</List>
          </Card>}
          <Card role="region" aria-label="Calls by month">
            <CardHeader title="Calls by month" subtitle={data.recent.length < t!.contacts ? `The latest ${data.recent.length} of ${t!.contacts}` : "Every call from this number"} ruled />
            <CardBody>
              <div className={tape.tape} role="img" style={{ "--tallest": Math.min(tallest, 12) } as CSSProperties}
                aria-label={`${t!.contacts} call${t!.contacts === 1 ? "" : "s"} by month: ${t!.answered} answered, ${t!.missed - t!.voicemails} missed, ${t!.voicemails} voicemail${t!.voicemails === 1 ? "" : "s"}.`}>
                {months.map(m => <div key={m.key} className={tape.month} data-empty={!m.contacts.length || undefined}>
                  <div className={tape.stack}>
                    {m.contacts.length > 12 && <b className={tape.more}>+{m.contacts.length - 11}</b>}
                    {(m.contacts.length > 12 ? m.contacts.slice(-11) : m.contacts).map(c => <Block key={c.interactionId} contact={c.contact} anchor={c.interactionId === id} title={`${day(c.startedAt)}, ${time(c.startedAt)} · ${kindNames[c.contact]}`} />)}
                  </div>
                  <span className={tape.monthLabel}>{m.label}</span>
                </div>)}
              </div>
              <ul className={tape.legend} aria-hidden>
                <li><Block contact="answered" />Answered <b>{t!.answered}</b></li>
                <li><Block contact="missed" />Missed <b>{t!.missed - t!.voicemails}</b></li>
                <li><Block contact="voicemail" />Voicemail <b>{t!.voicemails}</b></li>
                <li><Dot tone="neutral" data-anchor />This call</li>
              </ul>
            </CardBody>
          </Card>
          <Card role="region" aria-label="Every call">
            <CardHeader title="Every call" subtitle={`Newest first${data.recent.length < t!.contacts ? ` · the latest ${data.recent.length}` : ""}`} ruled />
            <List>{data.recent.map(row => <Row key={row.interactionId} row={row} anchor={row.interactionId === id} />)}</List>
          </Card>
        </div>}
    </div>
  </main>;
}
