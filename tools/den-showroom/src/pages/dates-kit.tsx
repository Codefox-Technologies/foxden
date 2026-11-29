import { useState } from 'react';
import { Calendar } from '@brand/react/Calendar';
import { DateInput, DatePicker, DateRangePicker, DateTimeField, PeriodPicker, TimeInput } from '@brand/react/DateField';
import type { DateRange } from '@brand/react/calendar-grid';
import { Field } from '@brand/react/Form';
import { LocaleProvider } from '@brand/react/locale';
import { localeDirection, type MessageOverrides } from '@brand/react/locale-defaults';
import { Button } from '@brand/react/controls';
import { FilterMenu, type FilterFacet } from '@brand/react/Filter';
import { Pagination } from '@brand/react/Navigation';
import { NotificationPanel, type NotificationItem } from '@brand/react/Notifications';
import type { NavigationMessages } from '@brand/react/messages/navigation';
import { PageHeader } from '@brand/react/feedback';
import { Force, InUse, Page, Section, Specimen } from '../kit';

const today = '2026-10-15';
const sizes = ['touch', 'default', 'sm', 'xs'] as const;
const states = ['hover', 'focus', 'pressed'] as const;

/** The library's own words for the date family, as a product would supply them. */
const ARABIC: MessageOverrides = { dates: { previousMonth: 'الشهر السابق', nextMonth: 'الشهر التالي', today: 'اليوم' } };
const FRENCH: MessageOverrides = { dates: {
  previousMonth: 'Mois précédent', nextMonth: 'Mois suivant', today: "Aujourd'hui", dateRange: 'Période', datePresets: 'Périodes types', rangeFrom: 'Du', rangeTo: 'Au',
  chooseStartDate: 'Choisissez une date de début', chooseEndDate: 'Choisissez une date de fin', rangeDays: count => `${count} ${count === 1 ? 'jour' : 'jours'}`,
  periods: { last_7_days: '7 derniers jours', this_month: 'Ce mois-ci', last_quarter: 'Trimestre dernier', custom: 'Personnalisée' },
} };

/** Outside the date family: a list's filters and its pager in French, and
 * the bell's panel in Arabic, read right to left. Pagination renders on the
 * server, so it takes its words and its lang as props. */
const FRENCH_LIST: MessageOverrides = { filter: {
  filter: 'Filtrer', clearAll: 'Tout effacer', anyOption: facet => `${facet} : tous`, selected: (facet, value) => `${facet} : ${value}`,
  find: facet => `Rechercher dans « ${facet} »`, noMatches: (facet, query) => `Aucun résultat pour « ${query} » dans « ${facet} »`, clear: facet => `Effacer le filtre « ${facet} »`,
  from: 'De', to: 'À', contains: 'Contient', apply: 'Appliquer', activeCount: (label, count) => `${label} (${count} ${count === 1 ? 'actif' : 'actifs'})`,
  andMore: (first, others) => `${first} et ${others} ${others === 1 ? 'autre' : 'autres'}`, list: labels => labels.join(' et '),
} };
const FRENCH_PAGER: Partial<NavigationMessages> = { pagination: 'Pagination', previous: 'Précédent', next: 'Suivant', range: (from, to, total) => total ? `${from} à ${to} sur ${total}` : `${from} à ${to}` };
const FACETS: FilterFacet[] = [
  { name: 'owner', label: 'Responsable', options: [{ value: 'dana', label: 'Dana Reyes', avatar: true }, { value: 'tobias', label: 'Tobias Kerr', avatar: true }] },
  { name: 'stage', label: 'Étape', multiple: true, options: ['Découverte', 'Proposition', 'Négociation', 'Gagnée'] },
];
/** Arabic counts take one of six forms; Intl.PluralRules says which. */
const arabicPlural = (count: number, forms: Record<'one' | 'two' | 'few' | 'many' | 'other', string>) => {
  const digits = new Intl.NumberFormat('ar-EG').format(count);
  return forms[new Intl.PluralRules('ar').select(count) as keyof typeof forms]?.replace('#', digits) ?? digits;
};
const ARABIC_BELL: MessageOverrides = { notifications: {
  title: 'الإشعارات', newCount: count => `${new Intl.NumberFormat('ar-EG').format(count)} جديدة`, markAllRead: 'تعليم الكل كمقروء',
  clearCount: count => `مسح ${new Intl.NumberFormat('ar-EG').format(count)}؟`, clearAll: 'مسح الكل', clearAllLabel: 'مسح كل الإشعارات', views: 'عرض',
  all: 'الكل', unread: 'غير المقروءة', unreadMark: 'غير مقروء', loading: 'جارٍ تحميل الإشعارات', loadFailed: 'تعذّر تحميل الإشعارات', tryAgain: 'حاول مرة أخرى',
  caughtUp: 'لا جديد لديك', nothingIn: view => `لا شيء في ${view}`, showEverything: 'عرض الكل',
  days: { Today: 'اليوم', Yesterday: 'أمس', 'This week': 'هذا الأسبوع', Earlier: 'في وقت سابق' },
  markRead: 'تعليم كمقروء', markReadLabel: title => `تعليم كمقروء: ${title}`, clear: 'مسح', clearLabel: title => `مسح: ${title}`, justNow: 'الآن',
  minutesAgo: minutes => `قبل ${arabicPlural(minutes, { one: 'دقيقة واحدة', two: 'دقيقتين', few: '# دقائق', many: '# دقيقة', other: '# دقيقة' })}`,
  hoursAgo: hours => `قبل ${arabicPlural(hours, { one: 'ساعة واحدة', two: 'ساعتين', few: '# ساعات', many: '# ساعة', other: '# ساعة' })}`,
  bell: unread => unread > 0 ? `الإشعارات، ${new Intl.NumberFormat('ar-EG').format(unread)} غير مقروءة` : 'الإشعارات',
} };
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const ARABIC_FEED: NotificationItem[] = [
  { id: 'a1', createdAt: minutesAgo(3), readAt: null, title: 'ذكرتك دانة في تجديد عقد هالسيون', label: 'ذكرتك دانة في تجديد عقد هالسيون', actor: { name: 'Dana Reyes' }, context: 'تجديد الربع الثالث' },
  { id: 'a2', createdAt: minutesAgo(180), readAt: null, title: 'تم توقيع العقد', label: 'تم توقيع العقد', tone: 'success', context: 'هالسيون هيلث' },
  { id: 'a3', createdAt: minutesAgo(60 * 30), readAt: minutesAgo(60 * 29), title: 'أُسند إليك طلب جديد', label: 'أُسند إليك طلب جديد', actor: { name: 'Tobias Kerr' } },
];

function FrenchList() {
  const [values, setValues] = useState<Record<string, string>>({ owner: 'dana', stage: 'Découverte,Proposition,Négociation' });
  return <div className="sr-stack">
    <FilterMenu facets={FACETS} value={values} onValueChange={setValues} />
    <Pagination from={1201} to={1250} total={18432} lang="fr-FR" words={FRENCH_PAGER} prevHref="#/dates-kit" nextHref="#/dates-kit" />
  </div>;
}

function MeetingForm() {
  const [result, setResult] = useState('');
  return <form className="sr-stack" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setResult(`Engineering standup: ${data.get('startsAt')}. Follow-up: ${data.get('followUp') || 'not set'}.`);
  }}>
    <PageHeader title="Engineering standup" description="Choose the meeting time and the date to check its commitments." />
    <DateTimeField label="Meeting date" name="startsAt" defaultValue="2026-10-16T09:30" today={today} timeZone="Europe/London" weekStartsOn={1} required step={15} />
    <DatePicker label="Follow-up date" hint="Leave empty if the team does not need a follow-up." name="followUp" today={today} min="2026-10-16" clearable />
    <div className="sr-row"><Button type="reset">Reset dates</Button><Button type="submit" variant="primary">Save meeting time</Button></div>
    <p role="status">{result || 'This specimen saves a preview here.'}</p>
  </form>;
}
function PeriodExample() {
  const [route, setRoute] = useState('/reports?owner=priya&period=this_month');
  return <div className="sr-stack">
    <PeriodPicker href={route} onNavigate={setRoute} today={today} storageKey="den-showroom:dates-period" />
    <p role="status">Report URL: <code>{route}</code></p>
  </div>;
}
function RangeExample() {
  const [range, setRange] = useState<DateRange>({ from: '2026-10-07', to: '2026-10-20' });
  return <DateRangePicker value={range} onValueChange={setRange} today={today} name="report" />;
}
export function DatesKitPage() {
  return <Page title="Dates and times" lede="Calendar days, inclusive ranges and the business clock. The form posts ISO values; people read the instance's date format.">
    <InUse>
      <Section title="Schedule a meeting" lede="Arctic's calendar hands a meeting time to this form. The shared fields keep the date, local clock and follow-up date together, with native validation and reset.">
        <Specimen wide caption="Engineering standup"><MeetingForm /></Specimen>
      </Section>
    </InUse>
    <Section title="Calendar" lede="A month of days to pick a date or a range from. Today is marked in ink and the selection in the accent; the arrow keys walk the days.">
      <div className="sr-grid">
        <Specimen caption="Single date, Monday first"><Calendar defaultValue="2026-10-14" today={today} /></Specimen>
        <Specimen caption="Empty, Sunday first"><Calendar today={today} weekStartsOn={0} /></Specimen>
        <Specimen caption="Inclusive range"><Calendar mode="range" defaultValue={{ from: '2026-10-07', to: '2026-10-20' }} today={today} /></Specimen>
        <Specimen caption="Bounds and unavailable dates"><Calendar today={today} min="2026-10-10" max="2026-10-25" disabledDates={['2026-10-19', '2026-10-22']} /></Specimen>
        <Specimen caption="Disabled"><Calendar defaultValue="2026-10-16" today={today} disabled /></Specimen>
        <Specimen caption="Read-only"><Calendar defaultValue="2026-10-21" today={today} readOnly /></Specimen>
        {states.map(state => <Specimen caption={`Selected day: ${state}`} key={state}><Force state={state} target='.fx-calendar-day[data-selected]'><Calendar defaultValue={today} today={today} /></Force></Specimen>)}
        {sizes.map(size => <Specimen caption={`Size: ${size}`} key={size}><Calendar today={today} defaultValue="2026-10-23" size={size} /></Specimen>)}
        <Specimen caption="Narrow, 280px"><div style={{ width: '100%', maxWidth: 280 }}><Calendar today={today} size="sm" /></div></Specimen>
        <Specimen caption="Locale: German, longest month label"><Calendar today="2026-09-15" locale="de-DE" /></Specimen>
      </div>
      <Specimen wide caption="Two months when the frame has 640px"><Calendar mode="range" defaultValue={{ from: '2026-10-26', to: '2026-11-06' }} today={today} numberOfMonths={2} /></Specimen>
    </Section>
    <Section title="LocaleProvider" lede="Sets the locale, time zone, reading direction and the library's own words for everything inside it. Without one, every component is en-GB, left to right and in English, exactly as before.">
      <div className="sr-grid">
        <Specimen caption="Arabic (Egypt): right to left, Saturday first, its own digits"><LocaleProvider locale="ar-EG" messages={ARABIC}><div dir={localeDirection('ar-EG')} lang="ar-EG"><Calendar today={today} defaultValue="2026-10-14" /></div></LocaleProvider></Specimen>
        <Specimen caption="American English: Sunday first"><LocaleProvider locale="en-US"><Calendar today={today} /></LocaleProvider></Specimen>
        <Specimen caption="Today in the provider's zone, Pacific/Kiritimati, with no today passed"><LocaleProvider timeZone="Pacific/Kiritimati"><Calendar /></LocaleProvider></Specimen>
      </div>
      <Specimen wide caption="French words from a product's dictionary"><LocaleProvider locale="fr-FR" messages={FRENCH}><DateRangePicker today={today} defaultValue={{ from: '2026-10-07', to: '2026-10-20' }} /></LocaleProvider></Specimen>
      <Specimen wide caption="Beyond dates, in French: a list's filters (open Filtrer) and its pager, with French spacing in the numbers"><LocaleProvider locale="fr-FR" messages={FRENCH_LIST}><FrenchList /></LocaleProvider></Specimen>
      <Specimen wide caption="Arabic, right to left: the bell's panel, its tabs, day headings and times, with Arabic plurals and digits"><LocaleProvider locale="ar-EG" messages={ARABIC_BELL}><div className="sr-panel-fit" dir={localeDirection('ar-EG')} lang="ar-EG"><NotificationPanel items={ARABIC_FEED} onOpen={() => {}} onMarkRead={() => {}} onMarkAllRead={() => {}} onDismiss={() => {}} onClearAll={() => {}} /></div></LocaleProvider></Specimen>
    </Section>
    <Section title="DateInput" lede="A typed date with no calendar, for dates people know, such as an expiry date. Try 31/02/2026 and leave the field.">
      <div className="sr-grid">
        <Specimen caption="Empty"><DateInput label="Contract begins" name="contractBegins" /></Specimen>
        <Specimen caption="Filled and clearable"><DateInput label="Signature deadline" defaultValue="2026-10-28" clearable /></Specimen>
        <Specimen caption="Invalid"><Field label="Review date" error="Choose a date on or after 15/10/2026"><DateInput defaultValue="2026-10-10" min={today} aria-invalid /></Field></Specimen>
        <Specimen caption="Read-only"><DateInput label="Document issued" defaultValue="2026-09-30" readOnly /></Specimen>
        <Specimen caption="Disabled"><DateInput label="Archive date" defaultValue="2026-12-31" disabled /></Specimen>
        <Specimen caption="Long label and narrow width"><div style={{ width: '100%', maxWidth: 260 }}><DateInput label="The final date for accepting the amended partnership agreement" defaultValue="2026-11-20" /></div></Specimen>
        {states.map(state => <Specimen caption={`Input: ${state}`} key={state}><Force state={state}><DateInput label="Forecast closes" defaultValue="2026-10-30" /></Force></Specimen>)}
        {sizes.map(size => <Specimen caption={`Size: ${size}`} key={size}><DateInput label="Renewal date" size={size} defaultValue="2027-01-15" /></Specimen>)}
      </div>
    </Section>
    <Section title="DatePicker" lede="A typed date with a calendar beside it, for dates people look up. On a phone it uses the device's own date control.">
      <div className="sr-grid">
        <Specimen caption="British format"><DatePicker label="Meeting date" today={today} defaultValue="2026-10-16" clearable /></Specimen>
        <Specimen caption="Instance format: month first"><DatePicker label="Customer review" today={today} defaultValue="2026-10-22" format="MM/DD/YYYY" /></Specimen>
        <Specimen caption="Instance format: named month"><DatePicker label="Offer expires" today={today} defaultValue="2026-10-31" format="D MMM YYYY" /></Specimen>
        <Specimen caption="Instance format: ISO"><DatePicker label="Import cut-off" today={today} defaultValue="2026-11-02" format="YYYY-MM-DD" /></Specimen>
        <Specimen caption="Empty and bounded"><DatePicker label="Book a review" today={today} min={today} max="2026-11-30" required /></Specimen>
        <Specimen caption="Read-only"><DatePicker label="Recording date" defaultValue="2026-10-13" readOnly /></Specimen>
        <Specimen caption="Disabled"><DatePicker label="Next renewal" defaultValue="2027-01-01" disabled /></Specimen>
        <Specimen caption="Invalid"><Field label="Close date" error="This deal closes before its review."><DatePicker today={today} defaultValue="2026-10-10" aria-invalid /></Field></Specimen>
        {states.map(state => <Specimen caption={`Calendar trigger: ${state}`} key={state}><Force state={state} target=".fx-date-action"><DatePicker label="Demo date" today={today} defaultValue="2026-10-21" /></Force></Specimen>)}
        {sizes.map(size => <Specimen caption={`Size: ${size}`} key={size}><DatePicker label="Release date" size={size} today={today} defaultValue="2026-11-04" /></Specimen>)}
      </div>
    </Section>
    <Section title="DateRangePicker" lede="A start and an end date, typed or picked, with presets such as the last 7 days. Both ends count, and a backwards pick is put in order.">
      <Specimen wide caption="Controlled, 14 days"><RangeExample /></Specimen>
      <div className="sr-grid">
        <Specimen caption="Empty, pick either end"><DateRangePicker today={today} presets={[]} /></Specimen>
        <Specimen caption="Narrow, one month"><div style={{ width: '100%', maxWidth: 320 }}><DateRangePicker today={today} defaultValue={{ from: '2026-10-12', to: '2026-10-16' }} /></div></Specimen>
        <Specimen caption="Unavailable day inside a range"><DateRangePicker today={today} min="2026-10-01" max="2026-10-31" disabledDates={['2026-10-19']} /></Specimen>
        <Specimen caption="Read-only reporting window"><DateRangePicker today={today} defaultValue={{ from: '2026-10-01', to: '2026-10-14' }} readOnly /></Specimen>
        <Specimen caption="Disabled"><DateRangePicker today={today} defaultValue={{ from: '2026-10-05', to: '2026-10-09' }} disabled /></Specimen>
        <Specimen caption="Custom preset"><DateRangePicker today={today} presets={[{ value: 'renewal', label: 'Renewal review', range: { from: '2026-10-15', to: '2026-10-30' } }, { value: 'custom', label: 'Custom' }]} /></Specimen>
      </div>
    </Section>
    <Section title="TimeInput" lede="A 24-hour time, typed, with the arrow keys to step it. It refuses a time that cannot exist and says what it expects.">
      <div className="sr-grid">
        <Specimen caption="Empty"><TimeInput label="Start time" /></Specimen>
        <Specimen caption="15-minute steps"><TimeInput label="Standup begins" defaultValue="09:30" name="time" step={15} clearable /></Specimen>
        <Specimen caption="5-minute steps, business hours"><TimeInput label="Callback time" defaultValue="17:55" step={5} min="09:00" max="18:00" /></Specimen>
        <Specimen caption="Read-only"><TimeInput label="Call answered" defaultValue="14:08" readOnly /></Specimen>
        <Specimen caption="Disabled"><TimeInput label="Export starts" defaultValue="02:00" disabled /></Specimen>
        <Specimen caption="Invalid"><Field label="Support handover" error="Choose a time at or after 08:00"><TimeInput defaultValue="07:30" min="08:00" aria-invalid /></Field></Specimen>
        {states.map(state => <Specimen caption={`Time: ${state}`} key={state}><Force state={state}><TimeInput label="Daily digest" defaultValue="16:00" /></Force></Specimen>)}
        {sizes.map(size => <Specimen caption={`Size: ${size}`} key={size}><TimeInput label="Quiet hours begin" defaultValue="19:00" size={size} /></Specimen>)}
      </div>
    </Section>
    <Section title="DateTimeField" lede="A date and a time together in the business's own time zone, such as when a meeting starts. Half a value is not accepted.">
      <Specimen wide caption="London business time"><DateTimeField label="Product weekly" defaultValue="2026-10-16T10:00" timeZone="Europe/London" today={today} clearable /></Specimen>
      <div className="sr-grid">
        <Specimen caption="Empty"><DateTimeField label="Schedule a call" timeZone="Asia/Dubai" today={today} /></Specimen>
        <Specimen caption="Bounds include the time"><DateTimeField label="Book the signing room" defaultValue="2026-10-15T11:00" min="2026-10-15T10:00" max="2026-10-16T17:00" today={today} timeZone="Europe/London" /></Specimen>
        <Specimen caption="Read-only"><DateTimeField label="Recording started" defaultValue="2026-10-14T11:00" readOnly timeZone="Europe/London" /></Specimen>
        <Specimen caption="Disabled"><DateTimeField label="Scheduled archive" defaultValue="2026-12-01T02:00" disabled timeZone="UTC" /></Specimen>
        <Specimen caption="Narrow"><div style={{ width: '100%', maxWidth: 260 }}><DateTimeField label="Partnership review with Meridian Logistics" defaultValue="2026-10-23T14:30" timeZone="America/New_York" /></div></Specimen>
      </div>
    </Section>
    <Section title="PeriodPicker" lede="Chooses the period a report covers, from presets such as this month down to custom dates. The period lives in the address, so a shared link shows the same numbers.">
      <Specimen wide caption="Sales report, URL held in this preview"><PeriodExample /></Specimen>
      <div className="sr-grid">
        <Specimen caption="More period selected"><PeriodPicker href="/reports?period=last_quarter" onNavigate={() => {}} today={today} /></Specimen>
        <Specimen caption="Disabled"><PeriodPicker href="/reports?period=this_week" today={today} disabled /></Specimen>
        <Specimen caption="Read-only"><PeriodPicker href="/reports?period=today" today={today} readOnly /></Specimen>
        <Specimen caption="Narrow, wrapping row"><div style={{ width: '100%', maxWidth: 260 }}><PeriodPicker href="/reports?period=this_month" onNavigate={() => {}} today={today} /></div></Specimen>
        {states.map(state => <Specimen caption={`Preset: ${state}`} key={state}><Force state={state} target=".fx-period-link"><PeriodPicker href="/reports?period=today" onNavigate={() => {}} today={today} /></Force></Specimen>)}
      </div>
    </Section>
  </Page>;
}
