import { useState, type ReactNode } from 'react';
import { Board, BoardColumn, BoardCard, type BoardColumnData, type BoardRecord } from '@brand/react/Board';
import { moveCard } from '@brand/react/board-state';
import { AgendaView, CalendarEventBlock, DayView, MonthView, WeekView, type CalendarEvent } from '@brand/react/CalendarViews';
import { Age, LogoTile, Tag } from '@brand/react/Marks';
import { Person } from '@brand/react/Avatar';
import { Tabs, TabPanel } from '@brand/react/Tabs';
import { Button, Chip } from '@brand/react/controls';
import { Icon } from '@brand/react/icons';
import { PageHeader } from '@brand/react/feedback';
import { Force, InUse, Page, Section, Specimen } from '../kit';

/** Group 15: working pipeline moves and calendar views, with fixed clocks.
 * Products supply records, permissions, saving and event detail actions.
 */
interface Deal extends BoardRecord { project: string; owner: string; kind: string; days?: number; close?: string; urgent?: boolean }
const money = (value: number) => new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value);
const pipeline: readonly BoardColumnData<Deal>[] = [
  { id: 'booked', title: 'Discovery booked', ghost: true, total: 'Meetings to hold', items: [
    { id: 'belle', title: 'Belle Epoque Events', project: 'Emma Dubois', owner: 'Priya Raman', kind: 'Lead' },
  ] },
  { id: 'sat', title: 'Discovery sat', ghost: true, total: 'Qualify one to open it', items: [
    { id: 'kestrel', title: 'Kestrel Games', project: 'Hiroshi Sato', owner: 'Anselm Clarke', kind: 'Lead' },
  ] },
  { id: 'qualified', title: 'Qualified', stage: 1, progress: .15, limit: 5, items: [
    { id: 'pearl', title: 'Pearl Textiles', project: 'Prototype audit', owner: 'Anselm Clarke', kind: 'Discovery', value: 60000 },
    { id: 'gulf', title: 'Gulf Auto Parts', project: 'Prototype audit', owner: 'Youssef Ali', kind: 'Delivery', value: 45000 },
  ] },
  { id: 'scoping', title: 'Scoping / Audit', stage: 2, progress: .3, limit: 1, items: [
    { id: 'tidewater', title: 'Tidewater Agritech', project: 'Production sprint', owner: 'Anselm Clarke', kind: 'Warm', days: 13, close: '18 Nov', value: 54000 },
    { id: 'vltava', title: 'Vltava Labs', project: 'Production sprint', owner: 'Anselm Clarke', kind: 'Warm', days: 16, close: '12 Oct', value: 29000, urgent: true },
  ] },
  { id: 'poc', title: 'POC', stage: 3, progress: .6, items: [{ id: 'verde', title: 'Verde Mobility', project: 'Production sprint', owner: 'Youssef Ali', kind: 'Past close', days: 19, close: '11 Oct', value: 67000, urgent: true }, { id: 'oasis', title: 'Oasis Dental Group', project: 'Production sprint', owner: 'Priya Raman', kind: 'Cold', days: 7, close: '29 Nov', value: 41000 }] },
  { id: 'negotiation', title: 'Negotiation', stage: 4, progress: .8, items: [] },
  { id: 'won', title: 'Won', stage: 5, progress: 1, defaultCollapsed: true, items: [{ id: 'koi', title: 'Koi Games', project: 'Player support', owner: 'Anselm Clarke', kind: 'Delivery', value: 38000 }] },
];
const opportunities = pipeline.slice(2);
const stages = [{ label: 'Leads, not opportunities yet', columns: ['booked', 'sat'] }, { label: 'Opportunities', columns: ['qualified', 'scoping', 'poc', 'negotiation', 'won'] }];
const now = '2026-10-15T10:20:00Z';
const kinds = { external: { label: 'External', hue: 'purple' }, internal: { label: 'Internal', hue: 'teal' }, personal: { label: 'Personal', hue: 'pink' } } as const;
const events: CalendarEvent[] = [
  { id: 'standup', title: 'Engineering standup', start: '2026-10-15T08:30:00Z', end: '2026-10-15T09:00:00Z', kind: kinds.internal, people: [{ name: 'Priya Raman' }, { name: 'Anselm Clarke' }], details: 'Review the recording pipeline and agree the next release checks.', outcome: 'Recorded', tone: 'success' },
  { id: 'meridian', title: 'Meridian Logistics discovery', start: '2026-10-15T09:00:00Z', end: '2026-10-15T10:30:00Z', kind: kinds.external, people: [{ name: 'Marcus Ellery' }], details: 'Walk through the dispatch workflow with the operations team. The notetaker joins.', icon: <Icon name="bot" /> },
  { id: 'brightpath', title: 'BrightPath partnership check-in', start: '2026-10-15T09:30:00Z', end: '2026-10-15T10:45:00Z', kind: kinds.external, people: [{ name: 'Dana Whitfield' }], details: 'Confirm the referral handover and ownership of the proposal.' },
  { id: 'design', title: 'Design review: accessible scheduling and calendar navigation', start: '2026-10-15T09:45:00Z', end: '2026-10-15T11:00:00Z', kind: kinds.internal, details: 'Test the month overflow list and keyboard paths at a narrow width.' },
  { id: 'personal', title: 'Priya / Marcus 1:1', start: '2026-10-15T13:00:00Z', end: '2026-10-15T13:30:00Z', kind: kinds.personal, people: [{ name: 'Priya Raman' }, { name: 'Marcus Ellery' }] },
  { id: 'weekly', title: 'Product weekly', start: '2026-10-16T09:00:00Z', end: '2026-10-16T10:00:00Z', kind: kinds.internal, icon: <Icon name="bot-off" />, outcome: "Won't join" },
  { id: 'vendor', title: 'Vendor demo: rostering API', start: '2026-10-11T11:00:00Z', end: '2026-10-11T11:30:00Z', kind: kinds.external, outcome: 'Not admitted', tone: 'danger', details: 'Nobody let the notetaker in from the waiting room, so there is no recording or summary.' },
  { id: 'cancelled', title: 'Sales pipeline sync', start: '2026-10-13T10:00:00Z', end: '2026-10-13T10:30:00Z', kind: kinds.internal, cancelled: true },
  { id: 'workshop', title: 'Team planning workshop', start: '2026-10-14', end: '2026-10-16', allDay: true, kind: kinds.internal },
  { id: 'leave', title: 'Dana on leave', start: '2026-10-15', end: '2026-10-16', allDay: true, kind: kinds.personal },
  { id: 'summit', title: 'Partner summit', start: '2026-10-15', end: '2026-10-17', allDay: true, kind: kinds.external },
  { id: 'review', title: 'Quarterly document review', start: '2026-10-15', end: '2026-10-16', allDay: true, kind: kinds.internal },
];
const common = { events, now, timeZone: 'Europe/London' };
/** The same meetings with a glyph per kind, and the 1:1 private, with the notetaker joining. */
const kindGlyphs: Record<string, ReactNode> = { External: <Icon name="building-2" />, Internal: <Icon name="home" />, Personal: <Icon name="user-round" /> };
const glyphed: CalendarEvent[] = events.filter(event => ['meridian', 'personal', 'weekly', 'vendor', 'cancelled'].includes(event.id))
  .map(event => ({ ...event, kind: { ...event.kind, icon: kindGlyphs[event.kind.label] }, ...(event.id === 'personal' ? { titleIcon: <Icon name="lock" />, icon: <Icon name="bot" /> } : {}) }));
const states = ['hover', 'focus', 'pressed'] as const;
function Pipeline() {
  const [columns, setColumns] = useState(pipeline);
  const [selected, setSelected] = useState('verde');
  // A lead whose discovery meeting sat is qualified by its own action, which moves it on without opening it.
  const qualify = (id: string) => setColumns(current => moveCard(current, { cardId: id, columnId: 'qualified', index: current.find(c => c.id === 'qualified')!.items.length }).map(c => ({ ...c, items: c.items.map(deal => deal.id === id ? { ...deal, kind: 'Discovery' } : deal) })));
  return <div className="sr-stack">
    <PageHeader title="Opportunities" description="Codefox Services · Q4 pipeline, leads before opportunities" actions={<Button onClick={() => setColumns(pipeline)}>Reset moves</Button>} />
    <Board label="Opportunities by stage" columns={columns} onMove={setColumns} formatTotal={money} groups={stages} renderCard={deal => <BoardCard
       title={deal.title} lead={<LogoTile name={deal.title} size="sm" />} tone={deal.urgent ? 'urgent' : undefined}
      meta={deal.project} value={deal.value === undefined ? undefined : money(deal.value)}
      endMeta={<>{deal.days ? <Age since={new Date(+new Date(now) - deal.days * 86400000)} now={now} thresholds={{ attention: 30 * 86400000, urgent: 60 * 86400000 }} /> : '0d'} in stage</>}
      selected={selected === deal.id} onClick={() => setSelected(deal.id)}
      action={columns.find(c => c.id === 'sat')?.items.includes(deal) ? <Button size="xs" aria-label={`Qualify ${deal.title}`} trailing={<Icon name="arrow-right" />} onClick={() => qualify(deal.id)}>Qualify</Button> : undefined}
      chips={<>{deal.kind === 'Lead' ? <Tag hue="grey" size="sm">Lead</Tag> : deal.close ? <Tag hue="grey" size="sm">{deal.close}</Tag> : <span>No close date</span>}{!!deal.days && <Chip tone={deal.kind === 'Warm' ? 'success' : deal.kind === 'Cold' ? 'info' : 'danger'} icon={<Icon name={deal.kind === 'Past close' ? 'alert' : 'info'} size={12} />} size="sm">{deal.kind}</Chip>}</>}
      face={<Person name={deal.owner} size="sm" />} />} />
  </div>;
}
function MeetingCalendar() {
  const [selected, setSelected] = useState<string | null>('meridian');
  const selection = { selectedId: selected, onSelect: (event: CalendarEvent) => setSelected(event.id) };
  return <div className="sr-stack">
    <PageHeader title="October 2026" description="Every calendar you can see · Europe/London" />
    <Tabs label="Calendar view" variant="pills" defaultValue="month" items={[{ value: 'month', label: 'Month' }, { value: 'week', label: 'Week' }, { value: 'day', label: 'Day' }, { value: 'agenda', label: 'Agenda' }]}>
      <TabPanel value="month"><MonthView {...common} {...selection} month="2026-10" weekStartsOn={0} /></TabPanel>
      <TabPanel value="week"><WeekView {...common} {...selection} weekStart="2026-10-15" /></TabPanel>
      <TabPanel value="day"><DayView {...common} {...selection} date="2026-10-15" /></TabPanel>
      <TabPanel value="agenda"><AgendaView {...common} {...selection} from="2026-10-12" to="2026-10-18" /></TabPanel>
    </Tabs>
  </div>;
}
export function ViewsKitPage() {
  return <Page title="Boards and calendars" lede="Deals move between stages. Meetings share a clock, a kind and a place in the week. These views own presentation and selection; products own saving and fetching.">
    <InUse>
      <Section title="Team calendar" lede="One controlled selection across the month, week, day and agenda. Change the view, open an event and dismiss its details with Escape."><Specimen wide caption="Arctic calendar composition"><MeetingCalendar /></Specimen></Section>
    </InUse>
    <Section title="Board" lede="Deals or tasks as cards in stage columns, moved by dragging, a Move menu or the keyboard. A column's limit warns without blocking a move. A column loaded in part declares its true count, and its foot says how many it does not hold. Groups caption runs of columns, such as leads before opportunities; on a narrow board the tabs name each column instead.">
      <Specimen wide caption="Controlled pipeline: groups over ghost lead columns and stages, urgent cards, totals, stage bars and an advisory limit"><Pipeline /></Specimen>
      <div className="sr-grid">
        <Specimen caption="Narrow frame, one column per view"><div style={{ width: '100%', maxWidth: 340 }}><Board label="Mobile pipeline" defaultColumns={opportunities.slice(0, 3)} /></div></Specimen>
        <Specimen caption="Disabled moves"><Board label="Sync in progress" defaultColumns={opportunities.slice(0, 1)} disabled /></Specimen>
        <Specimen caption="Read-only, no move controls"><Board label="Pipeline snapshot" columns={opportunities.slice(2, 3)} readOnly /></Specimen>
        <Specimen caption="Loaded in part: two of 12 held"><Board label="Qualified, first cards" columns={[{ ...opportunities[0], limit: undefined, count: 12, total: '£325,000' }]} readOnly /></Specimen>
        <Specimen caption="Empty board"><Board label="New pipeline" defaultColumns={[]} /></Specimen>
        <Specimen caption="Loading"><Board label="Importing opportunities" loading /></Specimen>
      </div>
    </Section>
    <Section title="BoardColumn" lede="One stage of a board, with its count, total and limit. A column can fold to a narrow strip.">
      <div className="sr-grid">
        <Specimen caption="Empty stage"><BoardColumn title="Contract review" count={0} stage={4} total="£0" progress={0} /></Specimen>
        <Specimen caption="Over limit"><BoardColumn title="Scoping" count={5} limit={4} stage={2} total="£163,000" progress={.4}><BoardCard title="Oasis Dental Group" meta="Production discovery" /></BoardColumn></Specimen>
        <Specimen caption="Collapsed"><div style={{ display: 'flex' }}><BoardColumn title="Won this quarter" count={8} defaultCollapsed /></div></Specimen>
        <Specimen caption="Ghost lead column"><BoardColumn title="Discovery booked" count={3} ghost total="Meetings to hold"><BoardCard title="Belle Epoque Events" meta="Emma Dubois" chips={<Tag hue="grey" size="sm">Lead</Tag>} /></BoardColumn></Specimen>
        <Specimen caption="Long name, 260px"><div style={{ width: '100%', maxWidth: 260 }}><BoardColumn title="Awaiting procurement and legal approval" count={12} limit={12} stage={5} total="£1,245,000" /></div></Specimen>
      </div>
    </Section>
    <Section title="BoardCard" lede="One record on a board: its name, its value in the row's register, its people and how long it has sat in its stage. An action of its own, such as Qualify, sits beside opening it, never inside it. An urgent card keeps white paper with a softened ruby edge, its value and glyph in ruby, and says so to a screen reader.">
      <div className="sr-grid">
        <Specimen caption="Urgent: past its close date"><BoardCard title="Verde Mobility" lead={<LogoTile name="Verde Mobility" size="sm" />} meta="Production sprint" value="$67,000" tone="urgent" chips={<><Tag hue="grey" size="sm">11 Oct</Tag><Chip tone="danger" size="sm" icon={<Icon name="alert" size={12} />}>4d past close</Chip></>} face={<Person name="Youssef Ali" size="sm" />} endMeta="19d in stage" /></Specimen>
        <Specimen caption="Urgent, no value"><BoardCard title="Vltava Labs" meta="Production sprint" tone="urgent" chips={<Chip tone="danger" size="sm" icon={<Icon name="alert" size={12} />}>3d past close</Chip>} /></Specimen>
        <Specimen caption="Linked record"><BoardCard href="#/views-kit" title="Verde Mobility" meta="Production sprint · £67,000" chips={<Tag hue="green">Proposal</Tag>} face={<Person name="Youssef Ali" size="sm" />} /></Specimen>
        <Specimen caption="Selected"><BoardCard title="Kestrel Health" meta="Patient scheduling · £42,500" selected /></Specimen>
        <Specimen caption="An action of its own"><BoardCard title="Koi Games" lead={<LogoTile name="Koi Games" size="sm" />} meta="Hiroshi Sato" chips={<><Tag hue="grey" size="sm">Lead</Tag><Chip tone="info" size="sm" icon={<Icon name="calendar-check" size={12} />}>Met Thu 15 Oct</Chip></>} action={<Button size="xs" aria-label="Qualify Koi Games" trailing={<Icon name="arrow-right" />}>Qualify</Button>} face={<Person name="Anselm Clarke" size="sm" />} endMeta="0d in stage" /></Specimen>
        {states.map(state => <Specimen key={state} caption={`Selected card: ${state}`}><Force state={state} target=".fx-board-card"><BoardCard title={`Northwind ${state === 'hover' ? 'Studio' : state === 'focus' ? 'Retail' : 'Services'}`} meta={state === 'hover' ? 'Supplier onboarding' : state === 'focus' ? 'Order intake' : 'Contract automation'} selected /></Force></Specimen>)}
        <Specimen caption="Disabled"><BoardCard title="Archived partnership" meta="This record is no longer available." disabled /></Specimen>
        <Specimen caption="Router link"><BoardCard asChild title="Lumenworks" meta="Document signing"><a href="#/views-kit">Open Lumenworks</a></BoardCard></Specimen>
        <Specimen caption="Long title, 240px"><div style={{ width: '100%', maxWidth: 240 }}><BoardCard title="Meridian Logistics international operations and regional dispatch" meta="A phased rollout across six depots, with onboarding for each local team." /></div></Specimen>
      </div>
    </Section>
    <Section title="WeekView" lede="A week of meetings on an hourly grid in one time zone. Meetings that overlap sit side by side, each at least half the day wide, with the later start drawn above. The now tag sits in the hour gutter, clear of every title.">
      <Specimen wide caption="Monday first, all-day overflow, overlaps side by side and the now tag in the gutter"><WeekView {...common} weekStart="2026-10-15" defaultSelectedId="brightpath" /></Specimen>
      <Specimen wide caption="Sunday first, another timezone"><WeekView {...common} weekStart="2026-10-15" weekStartsOn={0} timeZone="America/New_York" workingHour={4} /></Specimen>
      <div className="sr-grid"><Specimen caption="360px frame, one contained scroll region"><div style={{ width: '100%', maxWidth: 360 }}><WeekView {...common} weekStart="2026-10-15" /></div></Specimen><Specimen caption="Empty week"><WeekView events={[]} timeZone="UTC" weekStart="2026-11-02" /></Specimen></div>
    </Section>
    <Section title="DayView" lede="One day's meetings on the same hourly grid. A short meeting shows only its title; the full time stays in its details.">
      <Specimen wide caption="Working day"><DayView {...common} date="2026-10-15" /></Specimen>
      <Specimen caption="Narrow day, 280px"><div style={{ width: '100%', maxWidth: 280 }}><DayView {...common} date="2026-10-15" /></div></Specimen>
    </Section>
    <Section title="CalendarEventBlock" lede="The same event block and details in a compact preview. Its time becomes a start time in a narrow frame, then yields to the title below 72px. A glyph and an outcome word follow the time; the outcome takes a status tone and its glyph, never the accent.">
      <div className="sr-grid">
        {states.map((state, index) => <Specimen key={state} caption={`Event: ${state}`}><Force state={state} target=".fx-calendar-event"><CalendarEventBlock event={events[index]} timeZone="Europe/London" /></Force></Specimen>)}
        <Specimen caption="Selected event"><CalendarEventBlock event={events[3]} timeZone="Europe/London" defaultSelectedId="design" /></Specimen>
        <Specimen caption="Read-only event"><CalendarEventBlock event={events[4]} timeZone="Europe/London" readOnly /></Specimen>
        <Specimen caption="Disabled event"><CalendarEventBlock event={events[5]} timeZone="Europe/London" disabled /></Specimen>
        <Specimen caption="Loading event"><CalendarEventBlock event={events[6]} timeZone="Europe/London" loading /></Specimen>
        <Specimen caption="Narrow block, 100px"><div style={{ width: '100%', maxWidth: 100 }}><CalendarEventBlock event={events[1]} timeZone="Europe/London" /></div></Specimen>
        <Specimen caption="Title only, 68px"><div style={{ width: '100%', maxWidth: 68 }}><CalendarEventBlock event={events[2]} timeZone="Europe/London" /></div></Specimen>
        {(['danger', 'warning', 'success', 'info'] as const).map(tone => <Specimen key={tone} caption={`Glyph and outcome, ${tone} tone`}><CalendarEventBlock timeZone="Europe/London" event={{ ...events[1], id: `tone-${tone}`, icon: <Icon name="bot" />, outcome: { danger: 'Not admitted', warning: 'Waiting to join', success: 'Recorded', info: 'Shared with you' }[tone], tone }} /></Specimen>)}
      </div>
    </Section>
    <Section title="MonthView" lede="A month of meetings that fills its card, three to a day, with the rest behind a +n more link. Each event leads with its title, then its time, a glyph and an outcome word in its status tone. The legend counts the month, and may name a glyph the events draw. Under a 640px frame the month becomes its agenda. Today is underlined in ink.">
      <Specimen wide caption="Sunday-first month, selection, cancellation, glyphs with their key in the legend, toned outcomes and +n more"><MonthView {...common} month="2026-10" weekStartsOn={0} defaultSelectedId="meridian" legendExtra={<><Icon name="bot" />Notetaker will join</>} /></Specimen>
      <Specimen wide caption="Kind glyphs on the tags and leading each time; a private meeting's lock before its title, beside the bot"><MonthView {...common} events={glyphed} month="2026-10" weekStartsOn={0} legendExtra={<><Icon name="bot" />Notetaker will join</>} /></Specimen>
      <div className="sr-grid"><Specimen caption="Under 640px, the month's agenda"><div style={{ width: '100%', maxWidth: 320 }}><MonthView {...common} month="2026-10" /></div></Specimen><Specimen caption="Empty month"><MonthView events={[]} month="2026-11" timeZone="UTC" /></Specimen></div>
    </Section>
    <Section title="AgendaView" lede="Meetings as a list by day, skipping the empty days. Use it on a phone, or for the week ahead.">
      <Specimen wide caption="Selected event, kind tags, faces and cancellation"><AgendaView {...common} from="2026-10-12" to="2026-10-18" defaultSelectedId="personal" /></Specimen>
      <div className="sr-grid"><Specimen caption="No meetings"><AgendaView {...common} from="2026-11-01" to="2026-11-07" /></Specimen><Specimen caption="Long titles and faces at 280px"><div style={{ width: '100%', maxWidth: 280 }}><AgendaView {...common} events={events.slice(3, 5)} from="2026-10-15" to="2026-10-15" /></div></Specimen></div>
    </Section>
  </Page>;
}
