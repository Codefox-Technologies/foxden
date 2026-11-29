/** October's supplied meetings, with the library's month and week views. */
import { useState } from 'react';
import { MonthView, WeekView, type CalendarEvent } from '@brand/react/CalendarViews';
import { Button, Card, IconButton } from '@brand/react/controls';
import { CardBody, CardHeader } from '@brand/react/Card';
import { Dialog, DialogContent, DialogTitle } from '@brand/react/Dialog';
import { PageHeader } from '@brand/react/feedback';
import { Figure, FiguresBand } from '@brand/react/Figures';
import { HeadBand, ScopeLine } from '@brand/react/Frame';
import { Icon } from '@brand/react/icons';
import { Segmented } from '@brand/react/Filter';
import { Alert } from '@brand/react/Notice';
import { ButtonGroup } from '@brand/react/ButtonGroup';
import { toast } from '@brand/react/Toaster';
import data from './part-two-data.json';
import { LibraryGaps } from './gaps';

const kinds: Record<string, CalendarEvent['kind']> = { external: { label: 'External', hue: 'purple', icon: <Icon name="building-2" /> }, internal: { label: 'Internal', hue: 'teal', icon: <Icon name="home" /> }, personal: { label: 'Personal', hue: 'pink', icon: <Icon name="user-round" /> } };
/** The lab's line after the time: the bot alone means the notetaker will join; the other states say so in words. A
 * private meeting's lock leads its title, so it keeps the bot beside it. */
const statusOf = (status?: string, extra?: string): Pick<CalendarEvent, 'icon' | 'outcome' | 'tone' | 'titleIcon'> => ({
  ...(status === 'join' ? { icon: <Icon name="bot" /> }
    : status === 'skip' ? { icon: <Icon name="bot-off" />, outcome: "Won't join" }
    : status === 'failed' ? { outcome: 'Not admitted', tone: 'danger' as const } : {}),
  ...(extra === 'lock' ? { titleIcon: <Icon name="lock" /> } : {}),
});
const events: CalendarEvent[] = Object.entries(data.calendar).flatMap(([day, meetings]) => meetings.map(([time, title, kind, status, extra], index) => {
  const start = `2026-10-${day.padStart(2, '0')}T${time}:00+01:00`;
  return { id: `${day}-${index}`, title: title!, kind: kinds[kind!]!, start, end: Date.parse(start) + 30 * 60000, cancelled: status === 'cxl', ...statusOf(status, extra), details: <>
    {status === 'failed' ? <Alert tone="danger" title="Not admitted">Nobody let the notetaker in from the waiting room, so there is no recording, transcript or summary. Next time, ask the host to admit the notetaker when it knocks.</Alert> : <ScopeLine scope={status === 'join' ? 'Notetaker will join' : status === 'skip' ? "Won't join" : status === 'cxl' ? 'Cancelled' : 'Recorded'}>{extra === 'lock' ? 'Private meeting' : 'Synced just now'}</ScopeLine>}
    {status === 'failed' && <Button size="sm" onClick={() => toast('Meeting notes are outside this acceptance preview.')}><Icon name="file-pen-line" />Write your own notes</Button>}
  </> };
}));
function Failure() { return <Alert tone="danger" title="Not admitted">Nobody let the notetaker in from the waiting room, so there is no recording, transcript or summary. Next time, ask the host to admit the notetaker when it knocks.</Alert>; }
export function ArcticCalendar() {
  const [view, setView] = useState('month'), [date, setDate] = useState('2026-10-15'), [selected, setSelected] = useState<string | null>('14-0');
  const [failure, setFailure] = useState(false);
  const monthLabel = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
  const shift = (direction: number) => { const next = new Date(`${date}T12:00:00Z`); if (view === 'month') next.setUTCMonth(next.getUTCMonth() + direction); else next.setUTCDate(next.getUTCDate() + direction * 7); setDate(next.toISOString().slice(0, 10)); };
  const calendarProps = { events, timeZone: 'Europe/London', now: '2026-10-15T11:21:00+01:00', selectedId: selected, onSelect: (event: CalendarEvent) => setSelected(event.id), weekStartsOn: 0, legendExtra: <><Icon name="bot" />Notetaker will join</> };
  return <>
    <HeadBand><PageHeader title={monthLabel} description={date.startsWith('2026-10') ? '17 meetings this month · 6 upcoming, the notetaker joins 5 of them' : 'No meetings supplied for this month. Figures retain the October snapshot.'} actions={<>
      <ButtonGroup label={`Move by ${view}`}><IconButton variant="secondary" aria-label={`Previous ${view}`} onClick={() => shift(-1)}><Icon name="chevron-left" /></IconButton><Button onClick={() => setDate('2026-10-15')}>Today</Button><IconButton variant="secondary" aria-label={`Next ${view}`} onClick={() => shift(1)}><Icon name="chevron-right" /></IconButton></ButtonGroup>
      <Segmented label="Calendar view" value={view} onValueChange={setView} options={[{ value: 'month', label: 'Month' }, { value: 'week', label: 'Week' }]} />
      <IconButton variant="secondary" aria-label="Sync now" title="Sync now" onClick={() => toast('The preview retains the lab snapshot.')}><Icon name="refresh-cw" /></IconButton><Button variant="primary" onClick={() => toast('New meeting is outside this acceptance preview.')}><Icon name="plus" />New meeting</Button>
    </>} /><ScopeLine icon={<Icon name="calendar-days" />} scope="every calendar you can see">October 2026 · synced just now</ScopeLine>
      <FiguresBand label="October meeting summary, fixed lab snapshot"><Figure icon={<Icon name="bot" />} name="Notetaker joins" value={5} unit="of 6 upcoming" detail="Not Design review on Sat 17 Oct" /><Figure name="This month" value={17} unit="meetings" detail="7 external · 9 internal · 1 personal" /><Figure name="Recorded" value={9} unit="so far" detail="Latest: Engineering standup, today 09:30" /><Figure icon={<Icon name="circle-alert" />} name="Not admitted" value={1} tone="past" detail="Vendor demo, Sun 11 Oct: nobody let it in" /></FiguresBand>
    </HeadBand>
    <div className="acceptance-arctic-calendar">
      <Card>
        {view === 'month' ? <MonthView {...calendarProps} month={date.slice(0, 7)} label={monthLabel} /> : <WeekView {...calendarProps} weekStart={date} workingHour={9} label={`Week containing ${date}`} />}
      </Card>
      <Card><CardHeader title="Calendar summary" subtitle="October 2026, the lab's recorded month" actions={<Button size="sm" onClick={() => setFailure(true)}><Icon name="circle-alert" />Not admitted: Vendor demo</Button>} /><CardBody><ScopeLine scope="5 joining, 1 skipped">Not Design review, Sat 17 Oct · 17 meetings · 9 recorded</ScopeLine></CardBody></Card>
      <LibraryGaps fixture="The lab gives each meeting a start only, so the week view draws 30-minute meetings." />
    </div>
    <Dialog open={failure} onOpenChange={setFailure}><DialogContent><DialogTitle>Vendor demo: rostering API</DialogTitle><ScopeLine icon={<Icon name="calendar" />} scope="Sun 11 Oct, 12:00">External</ScopeLine><Failure /><Button onClick={() => toast('Meeting notes are outside this acceptance preview.')}><Icon name="file-pen-line" />Write your own notes</Button></DialogContent></Dialog>
  </>;
}
