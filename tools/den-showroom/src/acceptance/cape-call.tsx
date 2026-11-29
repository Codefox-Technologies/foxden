/** The call's fixed transcript and waveform data share one seek position. No recording is supplied. */
import { useState } from 'react';
import { Person } from '@brand/react/Avatar';
import { Waveform } from '@brand/react/AudioPlayer';
import { Button, Card, Chip, buttonClass } from '@brand/react/controls';
import { CardBody, CardFooter, CardHeader } from '@brand/react/Card';
import { FactsStrip } from '@brand/react/FactsStrip';
import { Segmented } from '@brand/react/Filter';
import { PageHeader } from '@brand/react/feedback';
import { HeadBand, ScopeLine } from '@brand/react/Frame';
import { Icon } from '@brand/react/icons';
import { DetailLayout } from '@brand/react/Layouts';
import { Link } from '@brand/react/Link';
import { MachineLine } from '@brand/react/MachineLine';
import { Insight } from '@brand/react/Notice';
import { SpanLanes } from '@brand/react/SpanLanes';
import { Timeline, TimelineEvent } from '@brand/react/Timeline';
import { Transcript, Utterance } from '@brand/react/Transcript';
import { timecode } from '@brand/react/transcript-state';
import { toast } from '@brand/react/Toaster';
import data from './part-two-data.json';
import { LibraryGaps } from './gaps';

const duration = 374;
const utterances = data.utterances as [number, string, string][];
const events = data.callEvents as [number | null, string, string | null, string, string?][];
const peaks = (channel: 'caller' | 'heard') => Array.from({ length: 150 }, (_, i) => {
  const second = i / 150 * duration;
  const hold = channel === 'heard' && second >= 151 && second < 192;
  const talk = hold || utterances.some(([at, speaker]) => speaker === (channel === 'caller' ? 'caller' : 'priya') && second >= at && second < at + (channel === 'caller' ? 13 : 9));
  return (talk ? hold ? 6 + 3 * Math.abs(Math.sin(i * .9)) : 8 + 13 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * .6)) : 1 + Math.abs(Math.sin(i * 2.3)) * 1.5) / 23;
});
const caller = peaks('caller'), heard = peaks('heard');
export function CapeCall() {
  const [at, setAt] = useState(112), [channel, setChannel] = useState('both');
  return <>
    <HeadBand composition="record"><PageHeader title="Support line" state={<Chip tone="success" icon={<Icon name="check-circle" />}>Resolved</Chip>} description="Thursday 15 October 2026 · 11:21 · Northwind Outdoor" actions={<><a className={buttonClass()} href="#/acceptance/cape-calls"><Icon name="arrow-left" />All calls</a><Button onClick={() => toast('The preview retains the lab snapshot.')}><Icon name="refresh-cw" />Refresh call</Button></>} />
      <FactsStrip items={[{ label: 'Status', value: 'Ended' }, { label: 'Duration', value: '6:14' }, { label: 'Agent', value: <Person name="Priya Shah" size="xs" /> }, { label: 'Direction', value: 'Inbound' }, { label: 'Line', value: '+44 20 3884 1200', mono: true }, { label: 'Caller', value: '+44 7700 900412', mono: true, sub: <Link href="#/acceptance/cape-call" onClick={event => { event.preventDefault(); toast('Caller history is outside this preview.'); }}>Caller history</Link> }, { label: 'In Fennec', value: <Person name="Marcus Webb" size="xs" /> }, { label: 'AI', value: <Chip size="sm" tone="accent" icon={<Icon name="file-text" />}>Transcript ready</Chip> }]} />
    </HeadBand>
    <div className="acceptance-cape-call"><DetailLayout asideTitle="Call events" asideTitleHidden main={<div className="acceptance-stack">
      <Card><CardHeader title="Recording" subtitle="Two channels: the caller, and what they heard" actions={<Segmented label="Listen to" size="sm" value={channel} onValueChange={setChannel} options={[{ value: 'both', label: 'Both channels' }, { value: 'caller', label: 'Caller' }, { value: 'heard', label: 'What the caller heard' }]} />} /><CardBody>
        {channel !== 'heard' && <><ScopeLine scope="Caller">Channel 1, their microphone</ScopeLine><Waveform label="Caller waveform" peaks={caller} duration={duration} time={at} onSeek={setAt} /></>}
        {channel !== 'caller' && <><ScopeLine scope="What the caller heard">Channel 2, agents and hold</ScopeLine><Waveform label="What the caller heard waveform" peaks={heard} duration={duration} time={at} onSeek={setAt} /></>}
        <SpanLanes label="Call attendance and hold" scale="full" duration={duration} now={at} events={[{ at: 151, label: 'Priya put Marcus on hold' }, { at: 192, label: 'Priya back on the line' }]} lanes={[{ name: 'On the line: Priya Shah', hue: 'bronze', spans: [{ from: 4, to: 367, label: 'Priya Shah' }] }, { name: 'On hold', hue: 'bronze', spans: [{ from: 151, to: 192, tone: 'hold', label: 'On hold' }] }]} />
      </CardBody><CardFooter>{timecode(at)} / 06:14 · Preview position. Hold 2:31 to 3:12.</CardFooter></Card>
      <Card><CardHeader title="Transcript" count={14} aside="Follows the recording; a line seeks to its time" ruled /><CardBody><Insight provenance={<MachineLine by="Machine summarised" icon={<Icon name="sparkles" />}>Cape, from the recording · today 11:29 · not yet reviewed</MachineLine>}>Marcus Webb's order NW-48177 was held at the Daventry hub after a sorting delay. Priya confirmed the courier ticket DPD-99120 and moved delivery to Friday; Marcus needs the boots before he leaves on Saturday.</Insight></CardBody>
        <Transcript aria-label="Call transcript" current={at} onSeek={setAt}>{utterances.map(([offset, who, text]) => <Utterance key={offset} at={offset} speaker={{ name: who === 'priya' ? 'Priya Shah' : 'Marcus Webb', role: who === 'priya' ? 'Agent' : 'Caller', hue: who === 'priya' ? 'bronze' : 'rose' }}>{text}</Utterance>)}</Transcript>
      </Card>
    </div>} aside={<Card><CardHeader title="Timeline" subtitle="9 events · recording time, time of day" ruled /><CardBody><Timeline timeZone="Europe/London" now={{ at: Date.parse('2026-10-15T11:21:09+01:00') + at * 1000, label: timecode(at), detail: 'preview position' }}>{events.map(([offset, title, detail, clock, actor]) => <TimelineEvent key={title} at={`2026-10-15T${clock}+01:00`} offset={offset === null ? undefined : offset < 0 ? `-${timecode(-offset)}` : timecode(offset)} title={<>{title}{actor && <Chip size="sm">{actor}</Chip>}</>}>{detail}</TimelineEvent>)}</Timeline></CardBody></Card>} />
      <LibraryGaps gaps={[]} fixture="No recording is supplied, so playback is not simulated; the lab's six supplied turns keep its stated total of 14." />    </div>
  </>;
}
