import { useState } from 'react';
import { Timeline, TimelineEvent } from '@brand/react/Timeline';
import { ReaderTimeline } from '@brand/react/ReaderTimeline';
import { Transcript, Utterance, type Speaker } from '@brand/react/Transcript';
import { SpanLanes, type SpanLane } from '@brand/react/SpanLanes';
import { Waveform } from '@brand/react/AudioPlayer';
import { TimeAxis, type AxisLane } from '@brand/react/Now';
import { Figure } from '@brand/react/Figures';
import { timecode } from '@brand/react/transcript-state';
import { FilterMenu } from '@brand/react/Filter';
import { SearchInput } from '@brand/react/inputs';
import { Button, Card, CardHeader, CardBody, Chip, IconButton } from '@brand/react/controls';
import { Icon } from '@brand/react/icons';
import { Force, InUse, Page, Section, Specimen } from '../kit';
import { JobStates } from './home-demos';

const now = Date.parse('2026-11-02T11:43:00Z');
const priya: Speaker = { name: 'Priya Shah', hue: 'bronze', role: 'Agent' };
const marcus: Speaker = { name: 'Marcus Webb', hue: 'rose', role: 'Caller' };
const rows = [
  { at: 6, speaker: priya, text: 'Northwind Outdoor, this is Priya. How can I help?' },
  { at: 11, speaker: marcus, text: 'My order was meant to arrive Tuesday and the tracking has not moved since Monday.' },
  { at: 28, speaker: marcus, text: 'I need the boots before I leave on Saturday.' },
  { at: 42, speaker: priya, text: 'I can check with the courier. Could you read me your order number?' },
  { at: 112, speaker: marcus, text: 'It is NW-48177. The delivery address is still the same.' },
  { at: 151, speaker: priya, text: 'I will put you on hold while I confirm the delivery date.' },
  { at: 192, speaker: priya, text: 'The courier has confirmed Friday. I have added their ticket number to your order.' },
];
const lanes: SpanLane[] = [
  { name: 'Caller', hue: 'rose', spans: [{ from: 11, to: 40 }, { from: 112, to: 139 }, { from: 210, to: 238 }] },
  { name: 'What the caller heard', hue: 'bronze', holdHue: 'azure', spans: [{ from: 6, to: 10 }, { from: 42, to: 110 }, { from: 151, to: 192, tone: 'hold' }, { from: 192, to: 210 }] },
  { name: 'Priya Shah on the line', hue: 'bronze', spans: [{ from: 4, to: 367 }] },
];
const peaks = Array.from({ length: 120 }, (_, i) => 0.15 + 0.7 * Math.abs(Math.sin(i * 1.3) * Math.cos(i * 0.4)));
function SharedScale() {
  const [at, setAt] = useState(112);
  return <div className="sr-stack"><Waveform label="What the caller heard" peaks={peaks} duration={374} time={at} onSeek={setAt} /><SpanLanes label="Call channels on the waveform's scale" duration={374} now={at} lanes={lanes} scale="full" /></div>;
}
const ticks = [0, 60, 120, 180, 240, 300, 374].map(at => ({ at, label: timecode(at), major: false }));
const dense: AxisLane[] = [{ id: 'versions', name: 'Versions', detail: 'Imported from git', marks: [40, 80, 100, 118, 230, 250, 280, 300].map((at, i) => ({ at, label: `Version ${i + 1}`, note: timecode(at), fill: 'grey' })) }];

function Audit() {
  const [filters, setFilters] = useState<Record<string, string>>({});
  const outcome = filters.kind === 'outcome';
  return <Timeline aria-label="Document audit trail" order="descending" now={{ at: now, label: 'now 11:43', detail: 'last event 11:42:56' }} filters={<FilterMenu facets={[{ name: 'kind', label: 'Event', options: [{ value: 'outcome', label: 'Outcomes' }] }]} value={filters} onValueChange={setFilters} />}>
    {!outcome && <TimelineEvent at={now - 30000} title="Accepted e-signing" by={{ name: 'Samuel Lee', hue: 'azure' }} icon={<Icon name="check-circle" />} code="ab220092ac">Data Processing Addendum</TimelineEvent>}
    <TimelineEvent at={now - 64000} title="Signed" by={{ name: 'Priya Raman', hue: 'bronze' }} tone="success" icon={<Icon name="check" />} code="31717da912" actions={[{ label: 'Open document', href: '#/time-kit' }]} actionsLabel="Actions for Priya's signature">Mutual NDA, Lumenworks</TimelineEvent>
    <TimelineEvent at={now - 90000} title="Declined" by={{ name: 'Marcus Ellery', hue: 'rose' }} tone="danger" icon={<Icon name="x" />} code="fc949b7612">Reseller Addendum, Q4 2026</TimelineEvent>
    {!outcome && <TimelineEvent at={now - 120000} title="Certificate attached" machine by="Corsac" icon={<Icon name="lock" />} code="f53ffff155">The signed copy and its certificate are ready to download.</TimelineEvent>}
  </Timeline>;
}
/** Speaker names that rename: the product opens its own way to rename; this one says who was asked for. */
function RenameSpeakers() {
  const [asked, setAsked] = useState('');
  return <div className="sr-stack"><Transcript onRenameSpeaker={speaker => setAsked(`Asked to rename ${speaker.name}.`)}>{rows.slice(0, 2).map(row => <Utterance key={row.at} at={row.at} speaker={row.speaker}>{row.text}</Utterance>)}</Transcript><output aria-live="polite" className="fx-hint">{asked}</output></div>;
}
function CallRecord() {
  const [current, setCurrent] = useState(112);
  const [query, setQuery] = useState('');
  const start = Date.parse('2026-11-02T11:21:09Z');
  return <div className="sr-stack">
    <div className="sr-row"><Chip tone="success">Resolved</Chip><span>Support line, Northwind Outdoor</span><Button onClick={() => setCurrent(0)}>Start again</Button><output aria-live="polite">{timecode(current)} / 6:14</output></div>
    <div className="sr-row"><Figure size="row" name="Call duration" value="6:14" unit="minutes" /><Figure size="row" name="Time on hold" value="41" unit="seconds" /></div>
    <SpanLanes label="Support call recording" duration={374} lanes={lanes} now={current} />
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', gap: 16, alignItems: 'start' }}>
      <Card><CardHeader title="Transcript" /><CardBody><SearchInput aria-label="Search transcript" value={query} onValueChange={setQuery} placeholder="Search the conversation" /><Transcript aria-label="Support line transcript" current={current} onSeek={setCurrent} highlight={query}>{rows.map(row => <Utterance key={row.at} at={row.at} speaker={row.speaker}>{row.text}</Utterance>)}</Transcript></CardBody></Card>
      <Card><CardHeader title="Timeline" /><CardBody><Timeline aria-label="Call events" now={{ at: start + current * 1000, label: timecode(current), detail: 'playhead' }}>
        <TimelineEvent at={start} offset="0:00" title="Recording started" />
        <TimelineEvent at={start + 4000} offset="0:04" title="Joined the call" by={priya}>Agent connected to the support line.</TimelineEvent>
        <TimelineEvent at={start + 151000} offset="2:31" title="Hold confirmed">Waiting for the courier.</TimelineEvent>
        <TimelineEvent at={start + 192000} offset="3:12" title="Resume confirmed">Delivery date confirmed.</TimelineEvent>
        <TimelineEvent at={start + 374000} offset="6:14" title="Call ended" />
      </Timeline></CardBody></Card>
    </div>
  </div>;
}
export function TimeKitPage() {
  return <Page title="Time and records" lede="Read what happened, seek to what was said, and see when people took part.">
    <InUse>
      <Section title="A support call" lede="Seek from a transcript timecode. The current utterance, recording lanes and event timeline follow the same playhead."><Specimen caption="Cape call, composed from library parts" wide><CallRecord /></Specimen></Section>
    </InUse>
    <Section title="Timeline" lede="What happened to a record, newest or oldest first, grouped by day; a plan runs oldest first with now marked, grouped by week or month. The audit version adds who did it, the exact time and a short hash.">
      <div className="sr-grid">
        <Specimen caption="Newest first, six-character hashes and outcome filters"><Audit /></Specimen>
        <Specimen caption="Compact audit with full times and short hashes"><Timeline variant="audit" order="descending" timeZone="Europe/London" aria-label="Signature events" now={{ at: now, label: 'now 11:43', detail: 'last event 11:42:56' }}>
          <TimelineEvent at={now - 4000} title="Samuel accepted e-signing" code="b22009aa10" icon={<Icon name="check" />}>Data Processing Addendum</TimelineEvent>
          <TimelineEvent at={now - 18000} title="Marcus opened it" code="fc578d10ac" icon={<Icon name="file" />}>Mutual NDA, Lumenworks</TimelineEvent>
          <TimelineEvent at={now - 34000} title="Priya signed" tone="success" code="31717d9912" icon={<Icon name="check" />}>Order Form, Harbor Freight Analytics</TimelineEvent>
          <TimelineEvent at={now - 65000} title="Sent to Samuel, then Ines" code="f53fff101a" older>Supplier Framework, Northwind Outdoor</TimelineEvent>
        </Timeline></Specimen>
        <Specimen caption="Day groups, exact times and a folded body"><Timeline groupBy="day" now={{ at: now, label: 'now 11:43' }} timeZone="Europe/London">
          <TimelineEvent at="2026-10-30T10:00:00Z" title="Proposal prepared" by={{ name: 'Dana Whitfield', hue: 'green' }}>The first draft includes the twelve clinics.</TimelineEvent>
          <TimelineEvent at="2026-11-01T16:30:00Z" title="Review notes" fold foldLabel="Read the review">The clinical team has asked for a separate schedule for each site. Dana will confirm the implementation dates after the facilities review.</TimelineEvent>
          <TimelineEvent at="2026-11-02T11:00:00Z" title="Redline received">The supplier has returned the revised liability clause.</TimelineEvent>
          <TimelineEvent at="2026-11-02T14:00:00Z" title="Legal review" ahead>Tom will check the revised wording.</TimelineEvent>
        </Timeline></Specimen>
        <Specimen caption="A plan: oldest first by month, spans, now, and a step with no date yet"><Timeline groupBy="month" timeFormat="date" now={{ at: '2026-12-15T12:00:00Z', label: 'Today' }} aria-label="Spring launch">
          <TimelineEvent at="2026-11-02" until="2026-11-20" title="Brief agreed" tone="success" by={{ name: 'Dana Whitfield', hue: 'green' }}>Goal: 400 sign-ups.</TimelineEvent>
          <TimelineEvent at="2026-12-01" title="Teaser email" tone="danger">Missed: still a draft.</TimelineEvent>
          <TimelineEvent at="2026-12-14" until="2027-01-10" title="Landing page live">Running now.</TimelineEvent>
          <TimelineEvent at="2027-01-12" title="Launch email" />
          <TimelineEvent at={null} undated="Not yet" title="Webinar" />
        </Timeline></Specimen>
        <Specimen caption="A record's history in the reader's zone, events as data"><ReaderTimeline order="descending" groupBy="day" events={[
          { key: 3, at: '2026-11-02T11:42:00Z', title: 'Published version 3', by: { name: 'Priya Raman', hue: 'bronze' }, fold: true, foldLabel: 'Details', children: 'Rewrote the refund section.' },
          { key: 2, at: '2026-11-01T16:30:00Z', title: 'Saved a draft', machine: true, by: 'Autosave' },
          { key: 1, at: '2026-10-30T10:00:00Z', title: 'Created the page', by: { name: 'Dana Whitfield', hue: 'green' } },
        ]} /></Specimen>
        <Specimen caption="Relative time, exact on hover"><Timeline timeFormat="relative"><TimelineEvent at={now} title="Shared with the delivery team">The handover is ready for review.</TimelineEvent></Timeline></Specimen>
        <Specimen caption="Empty and loading"><Timeline /><Timeline aria-busy="true" empty="Loading the document history…" /></Specimen>
        <Specimen caption="Long text in a narrow feed"><div style={{ width: '100%', maxWidth: 260 }}><Timeline><TimelineEvent at={now} title="Master Services Agreement, Northwind Robotics and Halcyon Health" by={{ name: 'Alexandra Montgomery-Williams', hue: 'jade' }} code="abcdef123456" actions={[{ label: 'Download certificate', href: '#/time-kit' }]} actionsLabel="Actions for the agreement">All parties have received a copy of the signed agreement.</TimelineEvent></Timeline></div></Specimen>
        {['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={`Folded body: ${state}`}><Force state={state} target="summary"><Timeline><TimelineEvent at={now} title={`Delivery review: ${state}`} fold>Check the revised site schedule and the courier confirmation.</TimelineEvent></Timeline></Force></Specimen>)}
      </div>
    </Section>
    <Section title="Transcript" lede="What was said in a call or a meeting, turn by turn, with timecodes that seek the recording. A search highlights its words in each turn.">
      <div className="sr-grid">
        <Specimen caption="Uncontrolled seeking and search hits"><Transcript defaultCurrent={11} highlight="boots">{rows.slice(0, 3).map(row => <Utterance key={row.at} at={row.at} speaker={row.speaker}>{row.text}</Utterance>)}</Transcript></Specimen>
        <Specimen caption="Read-only utterance and disabled seeking"><ol className="fx-transcript"><Utterance at={24} speaker={{ name: 'Raj Mehta', hue: 'rose', role: 'Clinical lead' }}>I have read the proposal twice. Can we start with the open questions?</Utterance></ol><Transcript disabled><Utterance at={37} speaker={{ name: 'Tom Okafor', hue: 'bronze' }}>The archived recording is not available for playback.</Utterance></Transcript></Specimen>
        {['hover', 'focus', 'pressed'].map((state, index) => <Specimen key={state} caption={`Timecode: ${state}`}><Force state={state}><Transcript defaultCurrent={0}><Utterance at={index * 20} speaker={{ name: 'Lena Fischer', hue: 'jade' }}>{['The implementation dates are confirmed.', 'We will review access before the pilot.', 'The site leads can join next Tuesday.'][index]}</Utterance></Transcript></Force></Specimen>)}
        <Specimen caption="Speaker names that rename"><RenameSpeakers /></Specimen>
        {['hover', 'focus'].map(state => <Specimen key={state} caption={`Speaker name: ${state}`}><Force state={state} target=".fx-utterance-rename"><Transcript onRenameSpeaker={() => {}}><Utterance at={49} speaker={{ name: 'Tom Okafor', hue: 'bronze' }}>I will have the redline ready by the third.</Utterance></Transcript></Force></Specimen>)}
        <Specimen caption="Marks and actions after the name (aside), kept on a continued utterance"><Transcript><Utterance at={12} speaker={{ id: 'lf', name: 'Lena Fischer', hue: 'jade' }} aside={<><Chip size="sm" tone="info">Captions</Chip><IconButton aria-label="Copy Lena Fischer's remark"><Icon name="copy" /></IconButton></>}>The implementation dates are confirmed.</Utterance><Utterance at={18} speaker={{ id: 'lf', name: 'Lena Fischer', hue: 'jade' }} aside={<Chip size="sm" tone="quiet">Transcribed</Chip>}>And the site leads can join next Tuesday.</Utterance></Transcript></Specimen>
        <Specimen caption="Narrow, long speaker name and long recording"><div style={{ width: '100%', maxWidth: 260 }}><Transcript defaultCurrent={3661}><Utterance at={3661} speaker={{ name: 'Alexandra Montgomery-Williams', hue: 'azure', role: 'External reviewer' }}>The schedule needs to cover each clinic, including the sites that join after the first review.</Utterance></Transcript></div></Specimen>
        <Specimen caption="Empty transcript"><Transcript /></Specimen>
      </div>
    </Section>
    <Section title="Jobs on one axis" lede="One row a job: the bar is its time, the fill the work done, one line marks today through every row, and a late job shows the gap with the word in it.">
      <JobStates />
    </Section>
    <Section title="Span lanes" lede="Who was on a call and when, as bars along its length with a playhead. Time on hold has its own colour and label.">
      <Specimen caption="Caller, what they heard and who was on the line" wide><SpanLanes label="Call channels" duration={374} now={112} lanes={lanes} /></Specimen>
      <Specimen caption="One time scale with a waveform: seek either, one playhead" wide><SharedScale /></Specimen>
      <div className="sr-grid"><Specimen caption="Five meeting speakers"><SpanLanes label="Meeting turns" duration={323} lanes={(['azure', 'jade', 'rose', 'bronze', 'green'] as const).map((hue, i) => ({ name: ['Priya Raman', 'Lena Fischer', 'Raj Mehta', 'Tom Okafor', 'Dana Whitfield'][i]!, hue, spans: [{ from: i * 20, to: i * 20 + 16 }, { from: 170 + i * 12, to: 179 + i * 12 }] }))} /></Specimen>
        <Specimen caption="Fit: the whole call in a 320px aside"><div style={{ width: '100%', maxWidth: 320 }}><SpanLanes label="Meeting turns, fitted" duration={323} fit lanes={(['azure', 'jade', 'rose', 'bronze', 'green'] as const).map((hue, i) => ({ name: ['Priya Raman', 'Lena Fischer', 'Raj Mehta', 'Tom Okafor', 'Dana Whitfield'][i]!, hue, spans: [{ from: i * 20, to: i * 20 + 16 }, { from: 170 + i * 12, to: 179 + i * 12 }, { from: 280 + i * 8, to: 286 + i * 8 }] }))} /></div></Specimen>
        <Specimen caption="Attendance, each name over its organisation"><SpanLanes label="Attendance, from each arrival until 11:31" duration={1860} fit lanes={([['Priya Raman', 'Northwind', 'azure', 0], ['Dana Whitfield', 'Halcyon Health', 'bronze', 120], ['Raj Mehta', 'Halcyon Health', 'rose', 160]] as const).map(([name, org, hue, from]) => ({ name, detail: org, hue, spans: [{ from, to: 1860 }] }))} /></Specimen>
        <Specimen caption="Narrow scroll region, focused"><div style={{ width: '100%', maxWidth: 260 }}><Force state="focus"><SpanLanes label="Long call participants" duration={374} lanes={lanes} now={0} /></Force></div></Specimen>
        <Specimen caption="Empty recording"><SpanLanes label="Recording intervals" duration={0} lanes={[]} /></Specimen>
      </div>
    </Section>
    <Section title="Time axis" lede="Events and stages placed along time, such as a deal's close-date runway. A label reads on from its mark, or back to it behind now; it flips rather than cross the now line, moves a row rather than overlap, puts its note under its name in a narrow space, and never cuts the date.">
      <Specimen caption="Dense versions, neutral marks and explicit time ticks" wide><TimeAxis label="Versions imported during the session" span={{ start: 0, end: 374 }} now={340} nowLabel="now 5:40" ticks={ticks} lanes={dense} settle /></Specimen>
      <Specimen caption="Commitments, parties and open deadlines" wide><TimeAxis label="Halcyon commitments" span={{ start: 0, end: 374 }} now={112} nowLabel="today" ticks={[{ at: 0, label: '2 Nov', major: true }, { at: 187, label: '9 Nov', major: false }, { at: 374, label: '16 Nov', major: true }]} settle lanes={[
        { id: 'priya', name: 'Priya Raman', hue: 'azure', marks: [{ at: 130, label: 'Send revised terms' }, { at: 200, label: 'Confirm pilot', open: true }] },
        { id: 'dana', name: 'Dana Whitfield', hue: 'green', marks: [{ at: 160, label: 'Clinical review' }, { at: 280, label: 'Site schedule', open: true }] },
        { id: 'team', name: 'Project milestones', marks: [{ at: 100, label: 'Kick-off', fill: 'grey' }, { at: 320, label: 'Pilot starts', fill: 'accent' }] },
      ]} /></Specimen>
      <Specimen caption="Deal stages: overdue labels read back from the now line, a label near the edge flips" wide><TimeAxis label="Open deal close dates" span={{ start: 0, end: 100 }} now={40} nowLabel="now" labelFit="shift" ticks={[{ at: 0, label: '2 Nov', major: true }, { at: 50, label: '9 Nov', major: false }, { at: 100, label: '16 Nov', major: true }]} lanes={[
        { id: 'qualified', name: 'Qualified', marks: [{ at: 92, label: 'Monsoon Travel', note: '17k', hue: 'stage-1' }] },
        { id: 'scoping', name: 'Scoping', marks: [{ at: 68, label: 'Tidewater Agritech', note: '54k', hue: 'stage-2' }] },
        { id: 'poc', name: 'Proof of concept', marks: [{ at: 26, label: 'Verde Mobility', note: '4 days past close', hue: 'stage-3', tone: 'urgent' }] },
        { id: 'proposal', name: 'Proposal', marks: [{ at: 58, label: 'Northgate Insurance', note: '92k', hue: 'stage-4' }] },
        { id: 'negotiation', name: 'Negotiation', marks: [{ at: 83, label: 'Crescent Pay', note: '120k', hue: 'stage-5' }] },
      ]} /></Specimen>
      <Specimen caption="Meeting kinds in a narrow frame"><div style={{ width: '100%', maxWidth: 320 }}><TimeAxis label="Upcoming meeting kinds" span={{ start: 0, end: 100 }} now={20} nowLabel="now" labelFit="shift" ticks={[]} lanes={[
        { id: 'meetings', name: 'Meetings', marks: [{ at: 45, label: 'Clinical delivery review', note: 'Tuesday', hue: 'teal' }, { at: 98, label: 'Procurement approval', note: 'Friday', hue: 'purple', open: true }] },
      ]} /></div></Specimen>
    </Section>
  </Page>;
}
