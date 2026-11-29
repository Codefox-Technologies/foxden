import { useState } from 'react';
import { Button, Chip, IconButton } from '@brand/react/controls';
import { Person } from '@brand/react/Avatar';
import { HeadBand, ScopeLine, SyncState } from '@brand/react/Frame';
import { PageHeader } from '@brand/react/feedback';
import { Figure, FiguresBand } from '@brand/react/Figures';
import { Table, THead, TBody, Tr, Th, Td, IdentCell, TableEmpty } from '@brand/react/Table';
import { BulkSelectionProvider, BulkBar, PickAll, PickBox, useBulkSelect } from '@brand/react/Selection';
import { ToolbarBand } from '@brand/react/ToolbarBand';
import { SearchInput } from '@brand/react/inputs';
import { FilterMenu, Segmented } from '@brand/react/Filter';
import { RowActions } from '@brand/react/RowActions';
import { Menu, MenuButton, MenuContent, MenuRadioGroup, MenuRadioItem } from '@brand/react/Popover';
import { LogoTile, Dot } from '@brand/react/Marks';
import { Icon, type IconName } from '@brand/react/icons';
import { Sparkline, PartsBar } from '@brand/react/Charts';
import { MachineLine } from '@brand/react/MachineLine';
import { Link } from '@brand/react/Link';
import { Meter } from '@brand/react/Notice';
import { VisuallyHidden } from '@brand/react/Spinner';
import { toast } from '@brand/react/Toaster';
import data from './collections-data.json';
import { LibraryGaps } from './gaps';

/** Lab data is frozen at its recorded instant. Actions only change this preview. */
const preview = (action: string) => toast(`${action} is outside this acceptance preview.`);
/** The lab's lucide names, all in the icon set. */
const labIcons: Record<string, IconName> = {};
const labIcon = (name: string) => labIcons[name] ?? name as IconName;
const formStatus = (status: string) => status === 'draft' ? 'Draft' : status === 'closed' ? 'Closed' : 'Published';

export function PampasForms() {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [sort, setSort] = useState('Recently updated');
  const [forms, setForms] = useState(data.forms);
  const shown = forms.filter(f => (status === 'all' || f.status === status) && `${f.name} ${f.key}`.toLowerCase().includes(query.toLowerCase()));
  if (sort === 'Name') shown.sort((a, b) => a.name.localeCompare(b.name));
  const selection = useBulkSelect(shown.map(f => f.key));
  function duplicate(keys: ReadonlySet<string>) {
    const copies = forms.filter(f => keys.has(f.key)).map((f, i) => ({ ...f, key: `${f.key}_copy_${forms.length + i}`, name: `${f.name} copy`, status: 'draft', v: null, n: 0, weeks: null, last: ['Created', 'just now'], flags: undefined, machine: undefined }));
    setForms(current => [...copies, ...current]);
    selection.clear();
    setStatus('all');
    toast(`${copies.length} ${copies.length === 1 ? 'form duplicated' : 'forms duplicated'} in this preview.`);
  }
  return <>
    <HeadBand>
      <PageHeader title="Forms" description="9 forms · 6 published, 2 drafts, 1 closed · 252 responses collected since 20 Aug" actions={<Button variant="primary" onClick={() => preview('New form')}><Icon name="plus" />New form</Button>} />
      <ScopeLine icon={<Icon name="building-2" />} scope="All 9 forms">in this workspace · responses counted to 10:19 today</ScopeLine>
      <FiguresBand label="Forms at 10:19">
        <Figure name="Responses, last 7 days" value="58" unit="across 5 forms" detail="Up 45% on the 40 the week before" />
        <Figure name="Live forms" value="6" unit="published" detail="4 collecting, 2 with no responses yet" pressed={status === 'published'} onPress={() => setStatus(status === 'published' ? 'all' : 'published')} />
        <Figure name="Unfinished drafts" value="29" detail="All on Customer experience survey Q3" />
        <Figure name="Needs a look" value="3" unit="forms" tone="attention" detail="Suspected spam, test mode, no responses" />
      </FiguresBand>
    </HeadBand>
    <div className="acceptance-pampas-forms">
      <BulkSelectionProvider selection={selection}>
        <Table caption="Forms in this workspace" wide toolbar={selection.count ? <BulkBar count={selection.count} total={selection.total} onClear={selection.clear} actions={[
          { label: 'Duplicate', icon: <Icon name="copy" />, onAction: () => duplicate(selection.picked) },
          { label: 'Export responses', icon: <Icon name="download" />, disabled: !forms.some(f => selection.has(f.key) && f.n), onAction: () => { preview('Export responses'); } },
        ]} /> : <ToolbarBand label="Find forms">
          <SearchInput aria-label="Search by name or key" placeholder="Search by name or key" value={query} onValueChange={setQuery} />
          <Segmented label="Status" value={status} onValueChange={setStatus} options={[{ value: 'all', label: 'All', hint: 9 }, { value: 'published', label: 'Published', hint: 6 }, { value: 'draft', label: 'Drafts', hint: 2 }, { value: 'closed', label: 'Closed', hint: 1 }]} />
          <Menu><MenuButton label={<><Icon name="arrow-down-wide-narrow" /><VisuallyHidden>Sort forms</VisuallyHidden></>} value={sort} /><MenuContent><MenuRadioGroup value={sort} onValueChange={setSort}>{['Recently updated', 'Name'].map(value => <MenuRadioItem key={value} value={value}>{value}</MenuRadioItem>)}</MenuRadioGroup></MenuContent></Menu>
        </ToolbarBand>}>
          <THead><Tr><Th><PickAll aria-label="Select all forms" /> Form</Th><Th>Status</Th><Th>Version</Th><Th numeric>Responses · last 9 weeks</Th><Th>Last activity</Th><Th aria-label="Actions" /></Tr></THead>
          <TBody>{shown.map(f => <Tr key={f.key} picked={selection.has(f.key)}>
            <Td><IdentCell lead={<LogoTile kind="form" name={f.name} icon={<Icon name={labIcon(f.icon)} />} />} pick={<PickBox id={f.key} aria-label={`Select ${f.name}`} />} title={<>{f.key === 'cx-survey-q3' ? <Link href="#/acceptance/pampas-results">{f.name}</Link> : f.name}{f.machine && <MachineLine compact by="Machine flagged" when="10:19" />}</>} titleText={f.name} mono sub={f.key} flags={<>{f.flags?.map(([tone, icon, label]) => <Chip key={label} size="sm" tone={tone === 'warning' ? 'warning' : tone === 'info' ? 'info' : 'quiet'} icon={<Icon name={labIcon(icon)} size={12} />}>{label}</Chip>)}{f.machine && <Link href="#/acceptance/pampas-results">Review 3 of 132 as spam</Link>}</>} /></Td>
            <Td><Chip size="sm" tone={f.status === 'published' ? 'success' : 'quiet'} icon={<Icon name={f.status === 'published' ? 'circle-check' : f.status === 'closed' ? 'lock' : 'pencil'} size={12} />}>{formStatus(f.status)}</Chip></Td>
            <Td>{f.v ? `v${f.v}` : 'Not published'}</Td>
            <Td numeric>{f.weeks && <Sparkline label={`${f.name}, last 9 weeks`} values={f.weeks} period="week" tone="accent" zeroBaseline width={84} height={24} />} {f.n}</Td>
            <Td>{f.last.join(' · ')}</Td>
            <Td><RowActions label={`Actions for ${f.name}`} actions={[...['Build', 'Logic', 'Responses', 'Summary', 'Share', 'Destinations', 'Versions'].map(label => label === 'Summary' && f.key === 'cx-survey-q3' ? { label, href: '#/acceptance/pampas-results' } : { label, run: () => preview(label) }), { label: 'Duplicate', icon: <Icon name="copy" />, run: () => duplicate(new Set([f.key])) }]} /></Td>
          </Tr>)}{!shown.length && <TableEmpty columns={6} title="No matching forms" filtered />}</TBody>
        </Table>
      </BulkSelectionProvider>
    </div>
  </>;
}

export function LibraryDocuments() {
  const [query, setQuery] = useState('');
  const rows = data.rows.filter(([name]) => String(name).toLowerCase().includes(query.toLowerCase()));
  return <>
    <HeadBand>
      <PageHeader title="Sales" description="21 folders at the top · 264 pages: 118 docs and 146 files · last changed 30 Oct" actions={<>
        <IconButton variant="ghost" aria-label="Trash" title="Trash" onClick={() => preview('Trash')}><Icon name="trash-2" /></IconButton>
        <IconButton variant="ghost" aria-label="Space settings" title="Space settings" onClick={() => preview('Space settings')}><Icon name="settings" /></IconButton>
        <Button onClick={() => preview('Upload')}><Icon name="upload" />Upload</Button>
        <Button onClick={() => preview('New folder')}><Icon name="folder-plus" />New folder</Button>
        <Button onClick={() => preview('New artifact')}><Icon name="app-window" />New artifact</Button>
        <Button variant="primary" onClick={() => preview('New page')}><Icon name="file-plus" />New page</Button>
      </>} />
      <ScopeLine scope="Team space" icon={<Icon name="users" />}>· Everyone in the organisation can open this space · as of Mon 2 Nov 11:35</ScopeLine>
    </HeadBand>
    <div className="acceptance-library-documents">
      <Table caption="Pages in Sales" stack toolbar={<ToolbarBand label="Search Sales"><SearchInput aria-label="Search the pages in Sales" placeholder="Search Sales" value={query} onValueChange={setQuery} /><FilterMenu value={{}} onValueChange={values => { if (values.kind) preview(`Search inside folders for ${values.kind.toLowerCase()}`); }} facets={[{ name: 'kind', label: 'Kind', options: [{ value: 'Docs', label: 'Docs', hint: 118 }, { value: 'Files', label: 'Files', hint: 146 }] }]} /></ToolbarBand>}>
        <THead><Tr><Th>Page</Th><Th width={150}>Inside</Th><Th width={150}>Changed</Th><Th width={52} aria-label="Open" /></Tr></THead>
        <TBody>{rows.map(([name, count, changed]) => <Tr key={name} onOpen={() => preview(`Open ${name}`)}>
          <Td><IdentCell lead={<LogoTile kind="form" hue="grey" name={String(name)} icon={<Icon name="folder" />} />} title={name} sub="Folder" /></Td>
          <Td>{count ? `${count} ${count === 1 ? 'page' : 'pages'}` : 'Empty'}</Td><Td>{changed}</Td>
          <Td><IconButton aria-label={`Open ${name}`} onClick={() => preview(`Open ${name}`)}><Icon name="chevron-right" /></IconButton></Td>
        </Tr>)}{!rows.length && <TableEmpty columns={4} title="No matching folders" filtered />}</TBody>
      </Table>
    </div>
  </>;
}

const outcomes: Record<string, string> = { resolved: 'Resolved', follow_up: 'Follow up', missed: 'Missed', unanswered: 'We called · no answer', voicemail: 'Voicemail' };
const resultOf = (call: typeof data.calls[number]) => call.live ? 'live' : ['missed', 'voicemail'].includes(call.out ?? '') ? 'Missed' : call.out === 'unanswered' ? 'We called · no answer' : 'Answered';
export function CapeCalls() {
  const [direction, setDirection] = useState('In and out');
  const [period, setPeriod] = useState('Today');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const setOutcome = (outcome: string) => setFilters(current => ({ ...current, outcome: current.outcome === outcome ? '' : outcome }));
  const calls = data.calls.filter(c => (direction === 'In and out' || c.dir === direction.toLowerCase()) && (!filters.outcome || resultOf(c) === filters.outcome || outcomes[c.out ?? ''] === filters.outcome) && (!filters.recording || c.rec === 'ready'));
  return <>
    <HeadBand>
      <PageHeader title="Calls" description="Recent calls across your centre, newest first." actions={<Button onClick={() => toast('Calls read again. This preview is fixed at 11:42 on 15 October.')}><Icon name="refresh-cw" />Refresh calls</Button>} />
      <ScopeLine icon={<Icon name="headset" />} scope="Northwind Outdoor">, every call in your centre · live, read again every 15 seconds while a call is live</ScopeLine>
      <FiguresBand label="Today's calls">
        <Figure name={<Dot tone="success">Live</Dot>} value="1" unit="call" detail="Tom Brennan on the Support line, since 11:38" />
        <Figure name="Answered" value="5" detail="3 resolved, 2 to follow up" pressed={filters.outcome === 'Answered'} onPress={() => setOutcome('Answered')} />
        <Figure name="Missed" value="2" detail="Both on the Support line; callbacks are in the Worklist" tone="attention" pressed={filters.outcome === 'Missed'} onPress={() => setOutcome('Missed')} />
        <Figure name="We called, not answered" value="1" detail="The Returns line, at 10:12" pressed={filters.outcome === 'We called · no answer'} onPress={() => setOutcome('We called · no answer')} />
      </FiguresBand>
    </HeadBand>
    <div className="acceptance-cape-calls">
      <Table caption="Calls at Northwind Outdoor" wide toolbar={<ToolbarBand label="Filter calls">
        <Segmented label="Period" options={['All loaded', 'Today', 'This week']} value={period} onValueChange={setPeriod} />
        <Segmented label="Direction" options={['In and out', 'In', 'Out']} value={direction} onValueChange={setDirection} />
        <FilterMenu value={filters} onValueChange={setFilters} facets={[{ name: 'outcome', label: 'Outcome', options: [{ value: 'Answered', label: 'Answered', hint: 5 }, { value: 'Resolved', label: 'Resolved', hint: 3 }, { value: 'Follow up', label: 'Follow up', hint: 2 }, { value: 'Missed', label: 'Missed', hint: 2 }, { value: 'We called · no answer', label: 'We called · no answer', hint: 1 }] }, { name: 'recording', label: 'Recording', options: [{ value: 'Has a recording', label: 'Has a recording', hint: 6 }] }]} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}><PartsBar label="9 calls today" width={168} size="sm" ranked tableView="hidden" showLegend={false} parts={[
          { label: "Answered", value: 5 }, { label: "Missed", value: 2 }, { label: "Live", value: 1 }, { label: "We called, not answered", value: 1 },
        ]} /><span>{data.calls.length} calls today</span></div>
      </ToolbarBand>}>
        <THead><Tr>{['Started', 'Number', 'Line', 'Agent', 'Duration', 'Outcome', 'Recording'].map(label => <Th key={label}>{label}</Th>)}</Tr></THead>
        <TBody>{calls.map(c => <Tr key={c.t}>
          <Td><IdentCell title={<Dot tone={c.live ? 'success' : resultOf(c) === 'Missed' ? 'attention' : 'neutral'} hollow={!c.live && (resultOf(c) === 'Missed' || resultOf(c) === 'We called · no answer')}>{c.t}</Dot>} sub={c.day} /></Td>          <Td><IdentCell lead={<Icon name={c.dir === 'in' ? 'phone-incoming' : 'phone-outgoing'} />} title={c.dir === 'in' ? 'In' : 'Out'} sub={c.num ?? 'Withheld'} mono={!!c.num} flags={c.fennec && <><Icon name="contact-round" />{c.fennec} in Fennec</>} /></Td>
          <Td><IdentCell title={c.line} sub={c.lineNo} mono /></Td>
          <Td>{c.agent ? <Person name={c.agent[0]} size="xs" hue={c.agent[0] === 'Tom Brennan' ? 'azure' : c.agent[0] === 'Priya Shah' ? 'bronze' : 'green'} /> : 'Unassigned'}</Td>
          <Td>{c.live ? <SyncState tone="live" /> : c.dur == null ? 'Not connected' : <IdentCell title={`${Math.floor(c.dur / 60)}:${String(c.dur % 60).padStart(2, '0')}`} sub={<Meter label="Call duration" value={c.dur} max={725} tone="accent" inline />} />}</Td>
          <Td>{c.live ? 'In progress' : <Chip size="sm" tone={c.out === 'resolved' ? 'accent' : 'quiet'}>{outcomes[c.out!]}</Chip>}</Td>
          <Td>{c.rec === 'capturing' ? <Chip size="sm" tone="quiet"><Dot tone="success">Capturing</Dot></Chip> : c.rec === 'ready' ? <><Chip size="sm" tone="accent" icon={<Icon name="disc-3" size={12} />}>Ready</Chip>{c.ai && <> <Chip size="sm" tone="accent" icon={<Icon name="file-text" size={12} />}>{c.ai}</Chip></>}</> : 'No recording'}</Td>
        </Tr>)}{!calls.length && <TableEmpty columns={7} title="No matching calls" filtered />}</TBody>
      </Table>
      <LibraryGaps gaps={[
        ['Chip', 'has no outline tone for a call to follow up (.chip.outline).'],
      ]} />
    </div>
  </>;
}
