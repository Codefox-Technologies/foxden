import { useState } from 'react';
import { Avatar, AvatarStack, Person } from '@brand/react/Avatar';
import { CardBody, CardFooter, CardHeader } from '@brand/react/Card';
import { Checkbox } from '@brand/react/Choice';
import { Button, Card, Chip, IconButton } from '@brand/react/controls';
import { CopyButton } from '@brand/react/copy';
import { Segmented } from '@brand/react/Filter';
import { PageHeader } from '@brand/react/feedback';
import { HeadBand, KeyFacts, SyncState } from '@brand/react/Frame';
import { Icon } from '@brand/react/icons';
import { SearchInput } from '@brand/react/inputs';
import { DetailLayout } from '@brand/react/Layouts';
import { Link } from '@brand/react/Link';
import { List, ListGroup, ListItem } from '@brand/react/List';
import { MachineLine } from '@brand/react/MachineLine';
import { Dot, Tag, type TagHue } from '@brand/react/Marks';
import { Alert, Insight, Meter } from '@brand/react/Notice';
import { SplitButton } from '@brand/react/ButtonGroup';
import { TimeAxis } from '@brand/react/Now';
import { personHueMap } from '@brand/react/person-hues';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@brand/react/Popover';
import { SpanLanes } from '@brand/react/SpanLanes';
import { ListPane, SplitPane } from '@brand/react/SplitPane';
import { Tabs } from '@brand/react/Tabs';
import { toast } from '@brand/react/toast-store';
import { ToolbarBand } from '@brand/react/ToolbarBand';
import { Transcript, Utterance } from '@brand/react/Transcript';
import data from './arctic-data.json';

const preview = (action: string) => toast(`${action}: preview only.`);
const summaryHref = '#/acceptance/arctic-meeting-summary';
const transcriptHref = '#/acceptance/arctic-meeting-transcript';
const people = [
  { name: 'Dana Whitfield', id: 'dana.whitfield@halcyon.example', org: 'Halcyon Health' },
  { name: 'Priya Raman', id: 'priya@northwind.example', org: 'Northwind' },
  { name: 'Raj Mehta', id: 'raj.mehta@halcyon.example', org: 'Halcyon Health' },
  { name: 'Tom Okafor', id: 'tom.okafor@northwind.example', org: 'Northwind' },
  { name: 'Lena Fischer', id: 'lena.fischer@northwind.example', org: 'Northwind' },
];
const hues = personHueMap(people);
const person = (name: string) => { const p = people.find(p => p.name === name)!; return { ...p, hue: hues.get(p.id) }; };
const segments = data.segments as [number, string, string][];
const durations = segments.map((s, i) => (segments[i + 1]?.[0] ?? 323) - s[0]);
const clock = (n: number) => `${Math.floor(n / 60).toString().padStart(2, '0')}:${(n % 60).toString().padStart(2, '0')}`;
const talk = (seconds: number) => seconds >= 60 ? `${Math.floor(seconds / 60)}m ${(seconds % 60).toString().padStart(2, '0')}s` : `${seconds}s`;
const date = (value: string) => Date.parse(value.length === 10 ? `${value}T00:00:00Z` : `${value}:00Z`);

function MeetingsPane() {
  const [filter, setFilter] = useState('All');
  type Meeting = { id: string; title: string; t: string; kind: string; p: string; dur: string; status: string; lock?: boolean; admins?: boolean };
  type Group = { g: string; cal?: boolean; items?: Meeting[]; days?: [string, Meeting[]][] };
  const groups = data.meetings as Group[];
  const visible = groups.filter(g => filter === 'All' || (filter === 'Done' ? g.g !== 'Upcoming' : g.g === filter));
  const row = (m: Meeting) => <ListItem key={m.id} title={m.title} lead={m.t} current={m.id === 'm_halcyonq4pr1'}
    onSelect={() => m.id === 'm_halcyonq4pr1' ? window.location.hash = summaryHref.slice(1) : preview(m.title)}
    sub={<><Dot hue={m.kind === 'external' ? 'purple' : m.kind === 'internal' ? 'teal' : 'pink'} size="sm">{m.p === 'zoom' ? 'Zoom' : 'Google Meet'}</Dot> · {m.dur}{m.status === 'join' ? <MachineLine compact by="Will join" /> : m.status === 'skip' ? " · Won't join" : ''}</>}
    trail={m.lock ? <Icon name="lock" /> : m.admins ? <Chip size="sm" icon={<Icon name="shield" size={12} />}>Admins</Chip> : undefined} />;
  return <ListPane title="Meetings" count="17 in October" actions={<><IconButton variant="ghost" aria-label="Archived meetings" title="Archived" onClick={() => preview('Archived meetings')}><Icon name="archive" /></IconButton><IconButton aria-label="New meeting" title="New meeting" onClick={() => preview('New meeting')}><Icon name="plus" /></IconButton></>}
    tabs={<Segmented label="Meetings" size="sm" value={filter} onValueChange={setFilter} options={['All', 'Upcoming', 'Done', 'Today', 'This week']} />}>
    <List label="Meetings" roving>{visible.map(g => <ListGroup key={g.g} label={g.g} count={g.items?.length ?? g.days?.reduce((n, [, ms]) => n + ms.length, 0)} aside={g.cal ? <IconButton aria-label="Open in calendar" onClick={() => preview('Calendar')}><Icon name="calendar-days" /></IconButton> : undefined}>
      {g.items?.map(row)}{g.days?.map(([day, ms]) => <ListGroup key={day} label={day}>{ms.map(row)}</ListGroup>)}
    </ListGroup>)}</List>
  </ListPane>;
}

function MeetingHead({ tab }: { tab: 'summary' | 'transcript' }) {
  return <><HeadBand composition="record"><PageHeader title={data.meeting.title}
    meta={[{ label: <Chip tone="success" icon={<Icon name="check" />}>Done</Chip> }, { label: <Tag hue="purple">External</Tag> }, { label: data.meeting.when, icon: <Icon name="calendar" /> }, { label: <Link href={summaryHref} onClick={e => { e.preventDefault(); preview('Google Meet'); }}>Google Meet</Link>, icon: <Icon name="video" /> }, { label: 'Everyone at Northwind Robotics', icon: <Icon name="globe" /> }]}
    actions={<><Menu><MenuTrigger asChild><IconButton aria-label="Archive or delete" title="Archive or delete"><Icon name="ellipsis" /></IconButton></MenuTrigger><MenuContent><MenuItem onSelect={() => preview('Archive')}><Icon name="archive" />Archive</MenuItem><MenuSeparator /><MenuItem tone="danger" onSelect={() => preview('Delete')}><Icon name="trash-2" />Delete</MenuItem></MenuContent></Menu><SplitButton variant="secondary" leading={<Icon name="sparkles" />} label="Enhance" menuLabel="More ways to enhance" onClick={() => preview('Enhance')} menu={['Sales discovery', 'Client check-in', 'One-to-one'].map(template => <MenuItem key={template} onSelect={() => preview(`Enhance as ${template}`)}>{template} notes</MenuItem>)} /><Button onClick={() => preview('Share')}><Icon name="share-2" />Share</Button></>} />
    <KeyFacts columns={4} items={[
      { label: 'Owner', value: <Person {...person('Priya Raman')} you size="xs" /> },
      { label: 'Action items', value: '3 open', sub: 'of 4, 1 on you', href: summaryHref },
      { label: 'Next deadline', value: '3 Nov', sub: 'redline to Dana, Tom Okafor' },
      { label: 'Attendance', value: <><AvatarStack people={data.meeting.invited.map(person)} max={5} />5 of 5</>, sub: 'in by 11:02' },
    ]} />
  </HeadBand>
    <div className="acceptance-tabs-row"><Tabs label="Meeting sections" value={tab} onValueChange={value => {
      if (value === 'summary' || value === 'transcript') window.location.hash = (value === 'summary' ? summaryHref : transcriptHref).slice(1);
      else preview(value === 'ask' ? 'Ask' : value === 'chat' ? 'Chat' : 'Notes');
    }} items={[{ value: 'notes', label: 'Notes', icon: <Icon name="file-text" /> }, { value: 'summary', label: 'Summary', icon: <Icon name="list-checks" /> }, { value: 'transcript', label: 'Transcript', count: 26, icon: <Icon name="audio-lines" /> }, { value: 'chat', label: 'Chat', count: 1, icon: <Icon name="messages-square" /> }, { value: 'ask', label: 'Ask', icon: <Icon name="message-circle" /> }]}
      aside={<>Links shared <Link href={summaryHref} title="northwind.example/docs/roster-template.csv" onClick={e => { e.preventDefault(); preview('roster-template.csv'); }}>roster-template.csv</Link></>} /></div>
  </>;
}


function Commitments() {
  return <Card><CardHeader glyph={<Icon name="calendar-range" />} title="Commitments" count={5} aside="dates from the summary above and your calendar" /><CardBody><TimeAxis label="Commitments by date" labelFit="shift" span={{ start: date('2026-10-05'), end: date('2026-12-08') }} now={date('2026-10-15T10:00')} nowLabel="now · Thu 15 Oct"
    ticks={[['2026-10-05', 'Oct'], ['2026-11-01', 'Nov'], ['2026-12-01', 'Dec'], ...['2026-10-12', '2026-10-19', '2026-10-26', '2026-11-09', '2026-11-16', '2026-11-23'].map(t => [t, String(Number(t.slice(8)))])].map(([t, label]) => ({ at: date(t), label, major: ['Oct', 'Nov', 'Dec'].includes(label) }))}
    lanes={[
      { id: 'meetings', name: <Dot hue="purple">Meetings</Dot>, marks: [{ at: date('2026-10-14T11:00'), label: 'This review', hue: 'purple', note: 'Wed 14 Oct', tone: 'done' }, { at: date('2026-10-20T15:00'), label: 'Halcyon Health contract redline', hue: 'purple', note: 'Tue 20 Oct 15:00' }] },
      { id: 'northwind', name: 'Northwind', marks: [{ at: date('2026-11-03T12:00'), label: 'Redline to Dana', note: 'by 3 Nov · Tom Okafor' }] },
      { id: 'halcyon', name: 'Halcyon Health', marks: [{ at: date('2026-11-12T12:00'), label: 'Board meets', note: '12 Nov' }, { at: date('2026-11-30T12:00'), label: 'Renewal signed', note: 'before the end of November', open: true }] },
    ]} /></CardBody></Card>;
}

export function ArcticSummary() {
  const [done, setDone] = useState([false, true, false, false]);
  return <SplitPane label="Meetings" detailLabel="Meeting summary" storageKey="acceptance-arctic-summary" defaultSize={320}><MeetingsPane /><><MeetingHead tab="summary" /><div className="acceptance-arctic-meeting-summary">
    <Insight icon={<Icon name="notebook-text" />} title="TL;DR" facts={[{ icon: <Icon name="file-pen-line" />, value: 'Redline to Dana', label: 'by 3 Nov' }, { icon: <Icon name="landmark" />, value: 'Halcyon board', label: 'meets 12 Nov' }, { icon: <Icon name="pen-tool" />, value: 'Renewal signed', label: 'before end of November' }]} provenance={<MachineLine when="yesterday 11:33 · not yet reviewed">Arctic, from the 26 transcript turns</MachineLine>} action={<Link href={transcriptHref}>Show the transcript</Link>}>{data.meeting.tldr}</Insight>
    <Commitments />
    <Card data-acceptance-half title="Action items" ruled aside={<>{done.filter(Boolean).length} of 4 done<Meter label="Action items done" value={done.filter(Boolean).length} max={4} tone="success" inline /></>}>
      <List>{data.meeting.actions.map(([title, name], i) => <ListItem key={String(title)} title={String(title)} wrap done={done[i]} lead={<Checkbox aria-label={String(title)} checked={done[i]} onChange={e => setDone(previous => previous.map((v, j) => i === j ? e.target.checked : v))} />} sub={<Person {...person(String(name))} detail={person(String(name)).org} you={name === 'Priya Raman'} size="xs" />} trail={<Chip tone={done[i] ? 'success' : 'quiet'} icon={<Icon name={done[i] ? 'check' : 'circle-dot'} />}>{done[i] ? 'Done' : 'Open'}</Chip>} />)}</List>
    </Card>
    <Card data-acceptance-half title="Decisions" ruled aside="4 agreed"><List>{data.meeting.decisions.map((decision, i) => <ListItem key={decision} title={decision} wrap lead={<Chip tone="success">{i + 1}</Chip>} />)}</List><CardBody><Alert tone="plain" size="sm" live="off" icon={<Icon name="arrow-right-circle" />} title="Next step">Redline to Dana by 3 November, copying Raj on the onboarding terms.</Alert></CardBody></Card>
    <Card data-acceptance-half><CardHeader glyph={<Icon name="users" />} title="Attendance" aside={<><Chip tone="success">5 of 5 joined</Chip>11:00 to 11:31</>} /><CardBody><SpanLanes fit duration={1860} label="Attendance, from each arrival until 11:31" lanes={data.meeting.joined.map(([name, joined]) => { const at = `11:${Math.floor(Number(joined) / 60).toString().padStart(2, '0')}`; return { name: String(name), detail: `${person(String(name)).org} · ${at}`, id: person(String(name)).id, hue: person(String(name)).hue, spans: [{ from: Number(joined), to: 1860, label: `${name}, joined ${at}` }] }; })} /></CardBody></Card>
    <Card data-acceptance-half><CardHeader glyph={<Icon name="tags" />} title="Topics" aside="5" /><CardBody>{data.meeting.topics.map(([label, hue]) => <Tag key={label} hue={hue as TagHue}>{label}</Tag>)}</CardBody></Card>
  </div></></SplitPane>;
}

export function ArcticTranscript() {
  const [query, setQuery] = useState('');
  const stats = people.map(p => ({ ...p, turns: segments.filter(s => s[1] === p.name).length, seconds: segments.reduce((n, s, i) => n + (s[1] === p.name ? durations[i] : 0), 0) })).sort((a, b) => b.turns - a.turns || b.seconds - a.seconds);
  return <SplitPane label="Meetings" detailLabel="Meeting transcript" storageKey="acceptance-arctic-transcript" defaultSize={320}><MeetingsPane /><><MeetingHead tab="transcript" /><div className="acceptance-arctic-meeting-transcript">
    <DetailLayout asideTitle="Speakers" asideTitleHidden main={<Card><ToolbarBand label="Transcript tools"><SearchInput aria-label="Search this transcript" placeholder="Search" value={query} onValueChange={setQuery} /><CopyButton label="Copy transcript" value={segments.map(([at, name, text]) => `${clock(at)} ${name}\n${text}`).join('\n\n')} /><SyncState tone="busy" icon={<Icon name="lock" />} title="Arctic is encrypting this transcript at rest, in the background. It has not finished yet.">Encrypting transcript</SyncState></ToolbarBand><Transcript highlight={query} onSeek={() => preview('Recording seek')} onRenameSpeaker={speaker => preview(`Rename ${speaker.name}`)}>{segments.map(([at, name, text]) => <Utterance key={at} at={at} speaker={person(name)}>{text}</Utterance>)}</Transcript></Card>}
      aside={<><Card><CardHeader glyph={<Icon name="audio-lines" />} title="Speakers" aside="5 · 26 turns" /><CardBody><SpanLanes fit duration={323} label="Who spoke when" lanes={stats.map(p => ({ name: p.name, id: p.id, hue: hues.get(p.id), spans: segments.flatMap(([from, name], i) => name === p.name ? [{ from, to: from + durations[i] }] : []) }))} /></CardBody><List variant="dense">{stats.map(p => <ListItem key={p.id} title={p.name} lead={<Avatar name={p.name} hue={hues.get(p.id)} size="md" label={p.name} />} sub={p.org} meta={<><Meter label={`${p.name}'s talk time`} aria-valuetext={talk(p.seconds)} value={p.seconds} max={stats.reduce((n, q) => Math.max(n, q.seconds), 0)} hue={hues.get(p.id)} inline />{` ${p.turns} turns · ${talk(p.seconds)}`}</>} onSelect={() => preview(`Rename ${p.name}`)} />)}</List><CardFooter actions={<Button size="sm" onClick={() => preview('Add speaker')}><Icon name="user-plus" />Add</Button>}>Names come from the call. Rename anyone here, or click their name in the transcript.</CardFooter></Card></>} />
  </div></></SplitPane>;
}
