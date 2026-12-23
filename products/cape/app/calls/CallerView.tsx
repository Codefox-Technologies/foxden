"use client";

import NextLink from "next/link";
import { clockTime, dayLabel, formatDate } from "@codefox/shared/format/index.ts";
import type { CallerHistory, CallerHistoryRow } from "@/lib/calls/caller-history";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card, Chip } from "@/packages/brand/react/controls";
import { FactsStrip } from "@/packages/brand/react/FactsStrip";
import { Icon } from "@/packages/brand/react/icons";
import { List, ListItem } from "@/packages/brand/react/List";
import { Dot } from "@/packages/brand/react/Marks";
import { ReaderTimeline, type ReaderTimelineEvent } from "@/packages/brand/react/ReaderTimeline";
import { Alert } from "@/packages/brand/react/Notice";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import { Page } from "../components/Page";
import { EmptyState, LoadFailed, NotFoundState } from "../components/States";
import { useCalls } from "./useCalls";
import { durationLabel } from "./types";
import { callerWord, unservedWords } from "./caller-links";
import { agentsLabel } from "./recording-marks";
import { OutcomeChip } from "./chips";
import { CallButton } from "../components/CallButton";
import { ContactName } from "../contacts/ContactName";
import { CallerSkeleton } from "./Skeletons";
import styles from "./Calls.module.css";

const why: Record<Exclude<CallerHistory["lookup"], "ok">, { title: string; body: string }> = {
  withheld: { title: "Number withheld", body: "The caller hid their number, so this call can’t be linked to any other. Each call from a withheld number stands alone." },
  unrecognised: { title: "Not a readable number", body: "The phone network sent something that isn’t a phone number, so there are no other calls to show." },
  "not-indexed": { title: "Not looked up yet", body: "Caller numbers are still being sorted after an update. Refresh in a minute: no calls are lost." },
  "no-number": { title: "No caller number", body: "No number was recorded for this call, so there are no other calls to show." },
};
const day = (iso: string) => dayLabel(iso);
const time = (iso: string) => clockTime(iso);
const calls_ = (n: number) => `${n} ${n === 1 ? "call" : "calls"}`;

function event(row: CallerHistoryRow, anchor: boolean): ReaderTimelineEvent {
  const out = row.direction === "outbound";
  const outcome = row.contact === "live" ? <Dot tone="success">On a call now</Dot>
    : row.outcome && unservedWords[row.outcome] ? <Chip size="sm" tone="warning">{unservedWords[row.outcome]}</Chip>
    : <OutcomeChip outcome={row.outcome} label={row.outcomeLabel} />;
  const recording = !row.recording || row.recording.importState === "deleted-by-retention" ? null
    : row.recording.playable ? <span className={styles.mark} title="Recording"><Icon name="disc-3" size={14} /><span className="fx-sr-only">Recording</span></span>
    : <span className={styles.muted} title={row.recording.importState === "quarantined" ? "Held for review: only a manager can play it." : "Only a team lead, a manager or the agent on the call can play it."}>Recorded</span>;
  const who = [row.lineLabel, row.agentNames.length ? agentsLabel(row.agentNames) : row.contact === "live" ? "Waiting" : "Nobody took it",
    row.durationMs !== null && row.contact === "answered" ? durationLabel(row.durationMs) : null].filter(Boolean).join(" · ");
  const direction = out ? "Outgoing" : "Incoming";
  return {
    key: row.interactionId, at: row.startedAt, "aria-current": anchor || undefined,
    icon: <Icon name={out ? "phone-outgoing" : "phone-incoming"} />,
    title: <>{row.viewable ? <NextLink className="fx-link" href={`/calls/${encodeURIComponent(row.interactionId)}`} aria-label={`Open the call of ${day(row.startedAt)}, ${time(row.startedAt)}`}>{direction}</NextLink> : direction}
      {anchor && <> <Chip size="sm" tone="quiet">This call</Chip></>}</>,
    children: <><span className={styles.chips}>{who}{outcome}{recording}</span>{row.note && <span className={styles.rowNote}>“{row.note}”</span>}</>,
  };
}

/** Addressed by the call: no phone number in any URL. */
export default function CallerView({ id }: { id: string }) {
  const { data, error, status, retry } = useCalls<CallerHistory>(`/api/calls/${encodeURIComponent(id)}/caller`);
  const anchorRow = data?.recent.find(r => r.interactionId === id);
  const back = anchorRow?.viewable === false ? { href: "/worklist", label: "Follow-ups" } : { href: `/calls/${encodeURIComponent(id)}`, label: "The call" };
  const title = "All calls with this number";

  if (error) return <Page composition="record" back={{ href: "/calls", label: "Calls" }} title={title}>
    {status === 404 ? <NotFoundState title="That call isn’t here" message="It may have been removed, the link may be mistyped, or it is a call you can’t see." back={{ href: "/calls", label: "Back to calls" }} />
      : <LoadFailed title="These calls didn’t load" message={error} onRetry={status === 401 || status === 403 ? undefined : retry} />}
  </Page>;
  if (!data) return <Page composition="record" back={back} title={title}
    description={<Skeleton width={280} height={15} style={{ maxWidth: "100%", display: "inline-block", verticalAlign: "middle" }} />} band={<Skeleton height={64} />}>
    <CallerSkeleton /></Page>;

  const number = data.number.display ?? callerWord(data.number.class);
  const t = data.totals, latest = data.recent[0], ok = data.lookup === "ok";
  const saved = data.anchor.savedContact ?? null;
  return <Page composition="record" className={styles.page} back={back} title={title}
    description={<>{data.number.display ? <ContactName number={data.number.display} lookup={{ [data.number.display]: saved }} clientId={data.anchor.clientId} />
      : number}{saved && <span className={styles.mono}>{` · ${number}`}</span>}{` · ${data.anchor.clientLabel}${ok && t.firstSeen ? ` · first call ${formatDate(t.firstSeen)}` : ""}`}</>}
    actions={<CallButton number={data.number.display} name={saved?.name ?? data.number.display} clientId={data.anchor.clientId} purpose="reply" label="Call back" variant="primary" size="default" />}
    band={ok ? <section aria-label="Calls with this number"><FactsStrip items={[
      { key: "calls", label: "Calls", value: t.contacts, figure: true },
      { key: "answered", label: "Answered", value: t.answered, figure: true },
      { key: "missed", label: "Missed", value: t.missed, figure: true, tone: t.missed ? "attention" : undefined, sub: t.voicemails ? `${t.voicemails} left a voicemail` : undefined },
      { key: "latest", label: "Last call", value: latest ? time(latest.startedAt) : "None", sub: latest ? day(latest.startedAt) : undefined },
    ]} /></section> : undefined}>
    {data.lookup !== "ok" ? <EmptyState title={why[data.lookup].title} hint={why[data.lookup].body} action={<NextLink className="fx-btn" href="/calls">Back to calls</NextLink>} />
      : <div className={styles.stack}>
        {data.incomplete && <Alert size="sm">Some earlier calls are still being sorted after an update, so a few may be missing here. Refresh in a minute.</Alert>}
        {data.openWork.length > 0 && <Card role="region" aria-label="Waiting in Follow-ups">
          <CardHeader glyph={<Icon name="inbox" />} title={`Waiting in Follow-ups: ${calls_(t.openWork)} to return`}
            actions={<NextLink className="fx-btn fx-btn-sm" href="/worklist">Open Follow-ups</NextLink>} />
          <List variant="dense">{data.openWork.slice(0, 3).map(w => <ListItem key={w.itemId} title={w.kind === "voicemail" ? "Voicemail to return" : "Missed call to return"}
            sub={`${day(w.createdAt)}, ${time(w.createdAt)}`} meta={w.claimedBy ? `${w.claimedBy} is returning it` : "Nobody has taken it yet"} />)}
            {t.openWork > 3 && <ListItem title={`and ${t.openWork - 3} more from this number`} />}</List>
        </Card>}
        <Card role="region" aria-label="Every call">
          <CardHeader title="Every call" subtitle={`Newest first${data.recent.length < t.contacts ? `, the latest ${data.recent.length} of ${t.contacts}` : ""}`} ruled />
          {data.recent.length ? <CardBody><ReaderTimeline order="descending" groupBy="day" aria-label="Every call" events={data.recent.map(row => event(row, row.interactionId === id))} /></CardBody>
            : <EmptyState bare title="No calls yet" hint="Calls with this number will be listed here." />}
        </Card>
      </div>}
  </Page>;
}
