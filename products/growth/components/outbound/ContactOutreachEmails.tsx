import NextLink from "next/link";
import { Chip } from "@/packages/brand/react/controls";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Icon } from "@/packages/brand/react/icons";
import { formatDuration } from "@codefox/shared/format/index.ts";
import type { GrowthCallFacts } from "@codefox/shared/contracts/growth-cape.ts";
import { STEP_ICON } from "@/components/outbound/flow";
import type { TimesInEvent } from "@/components/shell/TimesInTimeline";
import { getDb } from "@/lib/db/client";
import { callNotesFor } from "@/lib/outbound/call-facts";
import { contactOutreachBookings, contactOutreachChannels, contactOutreachEmails, type ContactOutreachBooking, type ContactOutreachChannel, type ContactOutreachEmail } from "@/lib/outbound/contact-emails";
import { BOOKING_WORDS, CHANNEL_ROW_WORDS, callOutcomeWords, WHATSAPP_READ_WORDS } from "@/lib/outbound/words";
import { BookingAfter } from "./BookingAfter";

/**
 * A caller's note is asked of Cape as the reader (`viewerEmail`), each time, and drawn as Cape lets them
 * see it (`lib/outbound/call-facts.ts`).
 */
export async function contactOutreachEvents(contactId: string, viewerEmail: string | null): Promise<TimesInEvent[]> {
  const [emails, channels, bookings] = await Promise.all([contactOutreachEmails(getDb(), contactId), contactOutreachChannels(getDb(), contactId), contactOutreachBookings(getDb(), contactId)]);
  if (!emails.length && !channels.length && !bookings.length) return [];
  const notes = await callNotesFor(viewerEmail, channels.flatMap((c) => (c.callId ? [{ callId: c.callId, ref: c.enrolmentId, practice: c.practice }] : [])));
  return [...emails.map(emailEvent), ...channels.map((c) => channelEvent(c, notes)), ...bookings.map(bookingEvent)];
}

function SequenceLink({ id, name }: { id: string; name: string }) {
  return (
    <Link asChild>
      <NextLink href={`/outreach/${id}`}>{name}</NextLink>
    </Link>
  );
}

function bookingEvent(b: ContactOutreachBooking): TimesInEvent {
  const W = BOOKING_WORDS;
  return {
    key: `booking-${b.enrolmentId}`,
    at: b.booking.booked_at,
    icon: <Icon name="calendar" />,
    title: (
      <span className="growth-chips">
        <SequenceLink id={b.sequenceId} name={b.sequence} />
        <Chip size="sm" tone={b.booking.state === "cancelled" ? "warning" : b.booking.state === "moved" ? "info" : "success"}>
          {W[b.booking.state]}
        </Chip>
      </span>
    ),
    children: (
      <>
        {W.bookedOn}
        {b.booking.state === "booked" ? null : (
          <>
            {". "}
            <BookingAfter booking={b.booking} />
          </>
        )}
        {b.booking.state === "cancelled" ? <span className="growth-muted">{`. ${W.stillStopped}`}</span> : null}
      </>
    ),
  };
}

function standing(c: ContactOutreachChannel): { label: string; tone: "quiet" | "accent" | "warning" | "info" | "success" } {
  const W = CHANNEL_ROW_WORDS;
  if (c.kind === "call") {
    if (c.call) return { label: callOutcomeWords(c.call), tone: c.call === "interested" || c.call === "meeting_booked" ? "success" : "info" };
    if (c.state === "open") return { label: W.onList, tone: "accent" };
    if (c.state === "skipped") return { label: W.notCalled, tone: "warning" };
    if (c.state === "withdrawn") return { label: W.takenOff, tone: "quiet" };
    return { label: W.waiting, tone: "quiet" };
  }
  if (c.state === "claimed") return { label: W.sentWaiting, tone: "accent" };
  // Read only where Meta's receipt came: a message with none stays Delivered, never "Not read".
  if (c.state === "sent") return { label: c.readAt ? WHATSAPP_READ_WORDS.read : c.delivered ? W.delivered : W.sent, tone: c.readAt || c.delivered ? "success" : "quiet" };
  if (c.state === "skipped" || c.state === "withdrawn" || c.state === "failed") return { label: W.notSent, tone: "warning" };
  return { label: W.waiting, tone: "quiet" };
}

function channelEvent(c: ContactOutreachChannel, notes: Map<string, GrowthCallFacts>): TimesInEvent {
  const s = standing(c);
  const what = c.kind === "call" ? CHANNEL_ROW_WORDS.call : c.template ? `${CHANNEL_ROW_WORDS.whatsapp}, ${c.template}${c.variables.length ? ` (${c.variables.join(", ")})` : ""}` : CHANNEL_ROW_WORDS.whatsapp;
  const told = c.callId ? notes.get(c.callId) : undefined;
  return {
    key: `channel-${c.stepRowId}`,
    at: c.at,
    icon: <Icon name={STEP_ICON[c.kind]} />,
    title: (
      <span className="growth-chips">
        <SequenceLink id={c.sequenceId} name={c.sequence} />
        <Chip size="sm" tone={s.tone}>
          {s.label}
        </Chip>
        {c.wroteBack ? (
          <Chip size="sm" tone="accent">
            {CHANNEL_ROW_WORDS.wroteBack}
          </Chip>
        ) : null}
      </span>
    ),
    children: (
      <>
        {what}
        {c.durationSec !== null ? `, ${formatDuration(c.durationSec)}` : null}
        {c.readAt ? (
          <>
            {`, ${WHATSAPP_READ_WORDS.readAt} `}
            <LocalTime at={c.readAt} className="growth-date-nowrap" />
          </>
        ) : null}
        {c.why ? <span className="growth-muted">{`. ${c.why}`}</span> : null}
        {told?.note ? (
          <span className="growth-call-note">
            <span className="fx-sr-only">{`${CHANNEL_ROW_WORDS.callerNote}: `}</span>
            {told.note}
          </span>
        ) : told?.noteHidden ? (
          <span className="growth-call-note growth-muted">{CHANNEL_ROW_WORDS.noteHidden}</span>
        ) : null}
      </>
    ),
  };
}

function emailEvent(e: ContactOutreachEmail): TimesInEvent {
  return {
    key: `email-${e.stepRowId}`,
    at: e.at,
    icon: <Icon name={STEP_ICON.email} />,
    title: (
      <span className="growth-chips">
        <SequenceLink id={e.sequenceId} name={e.sequence} />
        {e.state === "in_doubt" ? (
          <Chip size="sm" tone="warning">
            Not sure it went
          </Chip>
        ) : (
          <Chip size="sm" tone="quiet">
            Sent
          </Chip>
        )}
        {e.replied ? (
          <Chip size="sm" tone="accent">
            Replied
          </Chip>
        ) : null}
      </span>
    ),
    children: <>Outreach{e.mailbox ? `, from ${e.mailbox}` : null}</>,
  };
}
