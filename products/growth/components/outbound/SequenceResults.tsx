import NextLink from "next/link";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Funnel } from "@/packages/brand/react/Charts";
import { Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Icon } from "@/packages/brand/react/icons";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";
import { Alert, Meter } from "@/packages/brand/react/Notice";
import { ServiceMark } from "@/packages/brand/react/ServiceMark";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { formatDuration } from "@codefox/shared/format/index.ts";
import { KeepOnlyActions } from "@/components/outbound/KeepOnlyButton";
import { figure } from "@/lib/audience/words";
import type { VariantKey } from "@/lib/outbound/definition";
import type { MailboxView } from "@/lib/outbound/mailboxes";
import { meetingsWords } from "@/lib/outbound/meetings";
import type { SequenceResults } from "@/lib/outbound/results";
import { REPLY_LABEL_WORDS, SEQUENCE_FIGURES, WHATSAPP_READ_WORDS } from "@/lib/outbound/words";

export interface LatestReply {
  id: string;
  name: string;
  contactId: string | null;
  at: string;
  /** A stop request, else the reply's label (none until it is read). */
  words: string | null;
}

export const replyWords = (kind: string | null, label: string | null): string | null =>
  kind === "stop_request" ? "Asked to stop" : label && label in REPLY_LABEL_WORDS ? REPLY_LABEL_WORDS[label as keyof typeof REPLY_LABEL_WORDS] : null;

export function SequenceSoFar({ results, started = true, inNow, stopped, latest }: { results: SequenceResults; started?: boolean; inNow: number; stopped: number; latest: LatestReply[] }) {
  if (results.enrolled === 0) return null;
  const tracked = results.steps.filter((s) => s.opened !== null);
  const opened = tracked.reduce((n, s) => n + (s.opened ?? 0), 0);
  const clicked = tracked.reduce((n, s) => n + (s.clicked ?? 0), 0);
  const scanner = tracked.reduce((n, s) => n + (s.scannerClicks ?? 0), 0);
  // Zeros included, once anything tracked was sent: "at least 0" is still what tracking counted.
  const showTracked = tracked.length > 0 && results.reached > 0;
  const meetings = meetingsWords(results.meetings);
  const people = (n: number) => `${figure(n)} ${n === 1 ? "person" : "people"}`;
  const sentence = !started && results.reached === 0
    ? SEQUENCE_FIGURES.notStarted(results.enrolled)
    : `${inNow === results.enrolled ? `All ${figure(inNow)}` : figure(inNow)} in it now${stopped ? `, ${figure(stopped)} stopped` : ""}.`;
  return (
    <section className="growth-seq-col" aria-label="So far">
      <SectionHead title="So far" />
      <p className="growth-seq-lede">{sentence}</p>
      {results.reached > 0 || started ? (
        <Funnel
          compact
          dropOff
          label="From let in to a deal opened"
          tableView="hidden"
          steps={[
            { label: "Let in", value: results.enrolled },
            { label: "Reached", value: results.reached },
            { label: "Replied", value: results.replied },
            { label: "Interested", value: results.interested },
            { label: "Booked a meeting", value: results.booked },
            { label: "Deal opened", value: results.deals },
          ]}
        />
      ) : null}
      {results.calls.made > 0 || results.whatsapp.sent > 0 || meetings || showTracked ? (
        <ul className="growth-seq-channels">
          {results.calls.made > 0 ? (
            <li>
              <SuiteHead app="cape" size={16} alt="" />
              <span>{SEQUENCE_FIGURES.calls(results.calls.made, results.calls.timed, formatDuration(results.calls.talkSec, { minutes: results.calls.talkSec >= 3600 }))}</span>
            </li>
          ) : null}
          {results.whatsapp.sent > 0 ? (
            <li>
              <ServiceMark service="whatsapp" size={16} />
              <span>{WHATSAPP_READ_WORDS.figures(figure(results.whatsapp.sent), figure(results.whatsapp.delivered), results.whatsapp.read ? figure(results.whatsapp.read) : null)}</span>
            </li>
          ) : null}
          {meetings ? (
            <li>
              {results.meetings.arctic || results.meetings.cancelled ? <SuiteHead app="recall" size={16} alt="" /> : <Icon name="calendar" />}
              <span>{`Meetings booked: ${meetings}.`}</span>
            </li>
          ) : null}
          {showTracked ? (
            <li>
              <Icon name="mail" />
              <span>{`Opened, at least: ${figure(opened)}. Clicked: ${figure(clicked)}${scanner ? `, and ${figure(scanner)} ${scanner === 1 ? "click" : "clicks"} by mail scanners, counted apart` : ""}.`}</span>
            </li>
          ) : null}
        </ul>
      ) : null}
      {latest.length ? (
        <div className="growth-seq-replies">
          <h3 className="growth-seq-subhead">Latest replies</h3>
          <ul aria-label="Latest replies">
            {latest.map((r) => {
              const who = (
                <>
                  <Avatar name={r.name} size="sm" />
                  <span className="growth-seq-reply-words">
                    <span className="growth-seq-reply-name">{r.name}</span>
                    <span className="growth-muted">{r.words ?? "Not read yet"}</span>
                  </span>
                  <LocalTime at={r.at} format="relative" className="growth-muted" />
                </>
              );
              return <li key={r.id}>{r.contactId ? <NextLink href={`/contacts/${r.contactId}`}>{who}</NextLink> : <span>{who}</span>}</li>;
            })}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

export function SequenceVersions({ results, stepNames, keepOnly }: { results: SequenceResults; stepNames: Record<string, string>; keepOnly?: (stepId: string, key: VariantKey) => Promise<ActionState> }) {
  const versioned = [...new Set(results.steps.filter((s) => s.variant !== null).map((s) => s.stepId))].filter((id) => results.steps.filter((s) => s.stepId === id && s.variant !== null).length > 1);
  return (
    <>
      {versioned.map((stepId) => (
        <section key={stepId} className="growth-seq-col" aria-label={`Versions of ${stepNames[stepId] ?? "an email"}`}>
          <SectionHead title="Versions to try" aside={stepNames[stepId] ?? "An email"} />
          <Table caption={`Versions of ${stepNames[stepId] ?? "the email"}`} stack="line" embedded>
            <THead>
              <Tr>
                <Th>Version</Th>
                <Th numeric>Sent</Th>
                <Th numeric>Replied</Th>
                <Th numeric>Interested</Th>
                <Th numeric>Opened</Th>
                <Th numeric>Clicked</Th>
                {keepOnly ? (
                  <Th width={56}>
                    <span className="fx-sr-only">Actions</span>
                  </Th>
                ) : null}
              </Tr>
            </THead>
            <TBody>
              {results.steps
                .filter((s) => s.stepId === stepId && s.variant !== null)
                .map((s) => (
                  <Tr key={s.variant}>
                    <Td>{s.variant!.toUpperCase()}</Td>
                    <Td label="Sent" numeric>{figure(s.reached)}</Td>
                    <Td label="Replied" numeric>{figure(s.replied)}</Td>
                    <Td label="Interested" numeric>{figure(s.interested)}</Td>
                    <Td label="Opened" numeric>{s.opened === null ? "Not tracked" : figure(s.opened)}</Td>
                    <Td label="Clicked" numeric>{s.clicked === null ? "Not tracked" : figure(s.clicked)}</Td>
                    {keepOnly ? (
                      <Td end>
                        <KeepOnlyActions version={s.variant!.toUpperCase()} keep={keepOnly.bind(null, stepId, s.variant as VariantKey)} />
                      </Td>
                    ) : null}
                  </Tr>
                ))}
            </TBody>
          </Table>
        </section>
      ))}
    </>
  );
}

export function SendingHealth({ results, mailboxes }: { results: SequenceResults; mailboxes: MailboxView[] }) {
  if (!mailboxes.length) return null;
  const totals = new Map(results.mailboxes.map((m) => [m.mailboxId, m]));
  return (
    <section className="growth-seq-col" aria-label="Sending health">
      <SectionHead title="Sending health" />
      <ul className="growth-seq-mailboxes">
        {mailboxes.map((m) => {
          const so = totals.get(m.id);
          return (
            <li key={m.id}>
              {m.state === "paused" ? (
                <Alert tone="warning" title={`${m.address} is paused`}>
                  {m.pausedWords ?? "It sends nothing until it is resumed."}
                </Alert>
              ) : null}
              <div className="growth-seq-mailbox-head">
                <Avatar name={m.ownerName ?? m.address} size="sm" />
                <span className="growth-seq-reply-words">
                  <span className="growth-seq-reply-name">{m.address}</span>
                  {m.ownerName ? <span className="growth-muted">{m.ownerName}</span> : null}
                </span>
                <span className="growth-seq-mailbox-today">{`${figure(m.today.sent)} of ${figure(m.today.cap)} today`}</span>
              </div>
              <Meter inline value={m.today.sent} max={Math.max(m.today.cap, 1)} label={m.address} aria-valuetext={`${m.today.sent} of ${m.today.cap} sends today`} />
              <p className="growth-muted">
                {`${m.rampWords}. `}
                {so ? `So far ${figure(so.bounced)} bounced and ${figure(so.blocked)} ${so.blocked === 1 ? "block" : "blocks"}.` : "Nothing sent yet."}
                {m.state !== "active" && m.state !== "paused" ? (
                  <>
                    {" "}
                    <Chip tone="neutral" size="sm">{m.state === "connecting" ? "Connecting" : "Disconnected"}</Chip>
                  </>
                ) : null}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
