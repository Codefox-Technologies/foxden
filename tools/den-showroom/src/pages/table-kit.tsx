import { useState } from 'react';
import { Table, THead, TBody, Tr, Th, Td, IdentCell, TableSkeleton, TableEmpty } from '@brand/react/Table';
import { BulkBar, BulkSelectionProvider, PickAll, PickBox, useBulkSelect } from '@brand/react/Selection';
import { Figure, FiguresBand } from '@brand/react/Figures';
import { figureHref } from '@brand/react/den-v9';
import { LogoTile, Tag } from '@brand/react/Marks';
import { Person } from '@brand/react/Avatar';
import { Button, Chip } from '@brand/react/controls';
import { SearchInput } from '@brand/react/inputs';
import { Icon } from '@brand/react/icons';
import { Pagination } from '@brand/react/Navigation';
import { ActivityLog } from '@brand/react/ActivityLog';
import { ApiKeysPanel } from '@brand/react/ApiKeysPanel';
import { ToolbarBand } from '@brand/react/ToolbarBand';
import { FilterMenu } from '@brand/react/Filter';
import { Menu, MenuContent, MenuButton, MenuRadioGroup, MenuRadioItem } from '@brand/react/Popover';
import { RowActions } from '@brand/react/RowActions';
import { toast } from '@brand/react/Toaster';
import { Force, InUse, Page, Section, Specimen } from '../kit';
import type { PageProps } from './index';
import { Preview } from '../examples';

const FORMS = [
  { id: 'waitlist', name: 'Mobile app waitlist', status: 'draft', n: 0, hue: 'teal' },
  { id: 'client-intake', name: 'Client intake', status: 'draft', n: 0, hue: 'rose' },
  { id: 'partner-evening', name: 'Autumn partner evening RSVP', status: 'closed', n: 30, hue: 'blue' },
  { id: 'senior-designer', name: 'Senior product designer application', status: 'published', n: 0, hue: 'purple', test: true },
  { id: 'bug-report', name: 'Bug report', status: 'published', n: 30, hue: 'green' },
  { id: 'nps-pulse', name: 'Quarterly NPS pulse', status: 'published', n: 30, hue: 'rose' },
  { id: 'audit-request', name: 'Production audit request', status: 'published', n: 30, hue: 'teal' },
  { id: 'contact', name: 'Website enquiries', status: 'published', n: 0, hue: 'blue' },
  { id: 'cx-survey-q3', name: 'Customer experience survey Q3', status: 'published', n: 132, hue: 'purple' },
] as const;
const ACTIVITY = [
  { id: 'e1', at: '2026-11-02T10:15:00Z', who: { name: 'Priya Raman' }, what: 'Moved to Proposal', detail: <a href="#deal">Northwind renewal</a>, details: 'stage: Qualified to Proposal' },
  { id: 'e2', at: '2026-11-02T09:40:00Z', who: { name: 'Contract agent', kind: 'agent' as const }, what: 'Sent for signature', detail: 'Mutual NDA' },
  { id: 'e3', at: '2026-11-01T02:00:00Z', who: { name: 'Fennec', kind: 'machine' as const }, what: 'Archived 12 stale leads' },
];
const statusWords: Record<string, string> = { draft: 'Draft', published: 'Published', closed: 'Closed' };

/** A working list assembled only from library parts. Figures and FilterMenu
 * read the same state; filtering prunes hidden picks before any bulk action.
 */
export function FormsTableExample() {
  const [forms, setForms] = useState([...FORMS]);
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [sort, setSort] = useState('updated');
  const [current, setCurrent] = useState<string>();
  const shown = forms.filter(form => (!filters.status || form.status === filters.status) && `${form.name} ${form.id}`.toLowerCase().includes(search.toLowerCase()));
  if (sort === 'name') shown.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === 'responses') shown.sort((a, b) => b.n - a.n);
  const selection = useBulkSelect(shown.map(form => form.id));
  const selectedDrafts = forms.filter(form => selection.has(form.id) && form.status === 'draft');
  const skipped = selection.count - selectedDrafts.length;
  return <div className="sr-stack">
    <FiguresBand label="Workspace forms">
      <Figure name="Responses collected" value={252} unit="responses" detail="Across this sample workspace" />
      <Figure name="Live forms" value={forms.filter(form => form.status === 'published').length} unit="published" detail="Ready to collect responses" pressed={filters.status === 'published'} onPress={() => setFilters({ status: filters.status === 'published' ? '' : 'published' })} />
      <Figure name="Drafts" value={forms.filter(form => form.status === 'draft').length} detail="Still being written" pressed={filters.status === 'draft'} onPress={() => setFilters({ status: filters.status === 'draft' ? '' : 'draft' })} />
      <Figure name="Needs a look" value={3} unit="forms" tone="attention" detail="Test mode, spam review, no responses" />
    </FiguresBand>
    <BulkSelectionProvider selection={selection}>
      <Table caption="Forms in Northwind workspace" layout="fixed" stack wide
        toolbar={<><BulkBar count={selection.count} total={shown.length} onClear={selection.clear} note={skipped ? `${skipped} published or closed forms will be kept.` : 'Only unpublished drafts can be deleted.'} actions={[
          { label: 'Export responses', icon: <Icon name="download" />, onAction: () => { toast(`Export prepared for ${selection.count} forms`); } },
          { label: 'Delete drafts', destructive: true, disabled: !selectedDrafts.length, confirm: { title: `Delete ${selectedDrafts.length} drafts?`, message: `${selectedDrafts.map(form => form.name).join(', ')} will be deleted. Published and closed forms will be kept. This cannot be undone.`, confirmLabel: 'Delete drafts', tone: 'danger' }, onAction: () => { setForms(forms.filter(form => !selectedDrafts.includes(form))); selection.clear(); } },
        ]} />{!selection.count && <ToolbarBand label="Find forms">
          <SearchInput className="fx-toolbar-grow" aria-label="Search forms by name or key" placeholder="Search by name or key" value={search} onValueChange={setSearch} />
          <FilterMenu facets={[{ name: 'status', label: 'Status', options: Object.entries(statusWords).map(([value, label]) => ({ value, label })) }]} value={filters} onValueChange={setFilters} />
          <Menu><MenuButton label="Sort forms" value={sort === 'name' ? 'Name' : sort === 'responses' ? 'Most responses' : 'Recently updated'} /><MenuContent><MenuRadioGroup aria-label="Sort forms" value={sort} onValueChange={setSort}><MenuRadioItem value="updated">Recently updated</MenuRadioItem><MenuRadioItem value="name">Name</MenuRadioItem><MenuRadioItem value="responses">Most responses</MenuRadioItem></MenuRadioGroup></MenuContent></Menu>
        </ToolbarBand>}</>}
        footer={<Pagination from={shown.length ? 1 : 0} to={shown.length} total={shown.length} />}>
        <THead><Tr><Th width="43%"><PickAll />Form</Th><Th width="18%">Status</Th><Th width="12%">Version</Th><Th width="17%" numeric>Responses</Th><Th width="10%"><span className="fx-table-caption-hidden">Actions</span></Th></Tr></THead>
        <TBody>{shown.map(form => <Tr key={form.id} current={current === form.id} picked={selection.has(form.id)} href={`#form-${form.id}`} onOpen={() => setCurrent(form.id)}>
          <Td><IdentCell lead={<LogoTile kind="form" name={form.name} icon={<Icon name="file" />} />} pick={<PickBox id={form.id} name="forms" aria-label={`Select ${form.name}`} />} title={<a href={`#form-${form.id}`} onClick={event => { if (!event.ctrlKey && !event.metaKey) { event.preventDefault(); setCurrent(form.id); } }}>{form.name}</a>} sub={form.id} mono flags={form.id === 'senior-designer' ? <Chip tone="warning" size="sm" icon={<Icon name="info" />}>Test mode</Chip> : form.id === 'contact' ? <Chip size="sm" tone="quiet">No responses yet</Chip> : undefined} /></Td>
          <Td><Chip size="sm" tone={form.status === 'published' ? 'success' : 'quiet'} icon={<Icon name={form.status === 'published' ? 'check' : form.status === 'closed' ? 'lock' : 'file'} />}>{statusWords[form.status]}</Chip></Td>
          <Td>{form.status === 'draft' ? 'Not published' : 'v1'}</Td><Td numeric>{form.n}</Td>
          <Td align="right"><RowActions label={`Actions for ${form.name}`} actions={[{ label: 'Open form', run: () => setCurrent(form.id) }]} /></Td>
        </Tr>)}{!shown.length && <TableEmpty columns={5} title="No matching forms" hint="Try another name or clear the status filter." filtered bare action={<Button onClick={() => { setSearch(''); setFilters({}); }}>Clear filters</Button>} />}</TBody>
      </Table>
    </BulkSelectionProvider>
    {current && <p className="fx-hint" role="status">Open: {forms.find(form => form.id === current)?.name}. The leading marker stays separate from the picked rows.</p>}
  </div>;
}

function SmallTable({ compact = false, stack = false, wide = false, two = false }: { compact?: boolean; stack?: boolean; wide?: boolean; two?: boolean }) {
  return <Table caption="Signature requests" density={compact ? 'compact' : 'default'} stack={stack} wide={two ? 2 : wide} narrow={stack} layout="fixed" style={wide || two ? { minWidth: 820 } : undefined} maxHeight={220} footer="2 requests, 1 waiting on a signature">
    <THead><Tr>{two && <Th width={52}>No.</Th>}<Th width={wide || two ? 240 : '50%'}>Document</Th><Th>Signer</Th><Th numeric>Pages</Th></Tr></THead>
    <TBody><Tr current>{two && <Td>1</Td>}<Td><IdentCell title="Mutual NDA, Lumenworks" sub="Sent 15 October" lead={<LogoTile kind="form" name="Mutual NDA" icon={<Icon name="file" />} />} /></Td><Td><Person name="Priya Raman" /></Td><Td numeric>2</Td></Tr>
      <Tr>{two && <Td>2</Td>}<Td><IdentCell title="Offer letter, Hannah Okafor" sub="Completed 28 October" lead={<LogoTile kind="form" name="Offer letter" icon={<Icon name="check" />} />} /></Td><Td><Person name="Hannah Okafor" /></Td><Td numeric>4</Td></Tr></TBody>
  </Table>;
}
function PickSpecimen({ mode }: { mode: 'none' | 'some' | 'all' | 'disabled' | 'readonly' }) {
  const selection = useBulkSelect(['brief', 'notes'], { defaultValue: new Set(mode === 'some' ? ['notes'] : mode === 'all' || mode === 'readonly' ? ['brief', 'notes'] : []) });
  return <BulkSelectionProvider selection={selection}><div className="sr-row"><PickAll disabled={mode === 'disabled'} readOnly={mode === 'readonly'} /><IdentCell title="Discovery notes" sub="12 pages" lead={<LogoTile kind="form" name="Discovery notes" />} pick={<PickBox id="notes" aria-label="Select discovery notes" disabled={mode === 'disabled'} readOnly={mode === 'readonly'} />} /></div></BulkSelectionProvider>;
}
export function TableKitPage(_: PageProps) {
  return <Page title="Tables and selection" lede="Names stay in view, figures line up and bulk actions act only on the rows you can see.">
    <InUse>
      <Section title="A forms list" lede="Search, filter, sort, open and pick forms. The checkboxes appear over their tiles on hover or focus, and remain visible while anything is picked."><Specimen caption="Pampas forms, sample workspace"><FormsTableExample /></Specimen></Section>
    </InUse>
    <Section title="Table" lede="Rows of records with headings, for lists people scan and compare. On a phone each row stacks into a labelled card.">
      <Specimen caption="Default, 48px rows"><SmallTable /></Specimen>
      <Specimen caption="Compact, 40px rows"><SmallTable compact /></Specimen>
      <div className="sr-grid"><Specimen caption="Narrow container, cards with header labels"><div style={{ width: '100%', maxWidth: 380 }}><SmallTable stack /></div></Specimen>
        <Specimen caption="One sticky leading column"><div style={{ width: '100%', maxWidth: 440 }}><SmallTable wide /></div></Specimen>
        <Specimen caption="Two sticky leading columns"><div style={{ width: '100%', maxWidth: 440 }}><SmallTable two /></div></Specimen>
      </div>
      <Specimen caption="Visible caption, automatic layout, aligned totals"><Table caption="Support calls today" captionVisible narrow footer="Total connected time: 18:29"><THead><Tr><Th>Line</Th><Th align="center">Outcome</Th><Th numeric>Duration</Th></Tr></THead><TBody><Tr><Td>Support line</Td><Td align="center"><Chip tone="success">Resolved</Chip></Td><Td numeric>6:14</Td></Tr><Tr><Td>Returns line</Td><Td align="center"><Chip tone="warning">Follow up</Chip></Td><Td numeric>12:15</Td></Tr></TBody></Table></Specimen>
      <Specimen caption="Loading rows"><Table caption="Loading call history" aria-busy="true"><THead><Tr><Th>Caller</Th><Th>Agent</Th><Th>Duration</Th></Tr></THead><TBody><TableSkeleton rows={3} columns={3} /></TBody></Table></Specimen>
      <Specimen caption="Empty row spans the columns"><Table caption="Files in the new space"><THead><Tr><Th>Page</Th><Th>Changed</Th></Tr></THead><TBody><TableEmpty columns={2} title="This space is ready" hint="Upload the first document to share it with your team." bare /></TBody></Table></Specimen>
      <Specimen caption="Hover and the open row"><Force state="hover" target="tbody tr"><SmallTable /></Force></Specimen>
    </Section>
    <Section title="IdentCell" lede="The first cell of a row: the record's tile, its name, a short detail and any flags. Keep the monospaced style for a key, such as a form's slug.">
      <div className="sr-grid">
        <Specimen caption="Folder and muted detail"><IdentCell lead={<LogoTile kind="form" name="Coaching" icon={<Icon name="folder" />} />} title="Coaching" sub="17 pages" /></Specimen>
        <Specimen caption="Key with flags"><IdentCell lead={<LogoTile kind="form" name="Production audit" />} title="Production audit request" sub="audit-request" mono flags={<Tag hue="blue">Operations</Tag>} /></Specimen>
        <Specimen caption="Long name, narrow width"><div style={{ width: '100%', maxWidth: 240 }}><IdentCell title="Data Processing Addendum, Harbor Freight Analytics, United Kingdom" sub="Requested by Dana Whitfield on 15 October" /></div></Specimen>
        <Specimen caption="Name link, keyboard focus"><Force state="focus"><IdentCell title={<a href="#/table-kit">Master services agreement</a>} sub="Lumenworks, version 2" /></Force></Specimen>
      </div>
    </Section>
    <Section title="PickAll and PickBox" lede="Checkboxes for choosing rows, one on each row and one for every visible row. Shift and click picks a range, and rows hidden by a filter leave the selection.">
      <div className="sr-grid">{(['none', 'some', 'all', 'disabled', 'readonly'] as const).map(mode => <Specimen key={mode} caption={mode}><PickSpecimen mode={mode} /></Specimen>)}
        {['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={`Checkbox ${state}`}><Force state={state} target=".fx-checkbox"><PickSpecimen mode="some" /></Force></Specimen>)}
      </div>
    </Section>
    <Section title="BulkBar" lede="Takes the toolbar's place while rows are picked, with what you can do to all of them at once. A destructive action asks for confirmation first.">
      <Specimen caption="Selection with a skipped-record note"><BulkBar count={3} total={9} onClear={() => toast('Selection cleared')} note="2 published forms will be kept." actions={[{ label: 'Export responses', onAction: () => { toast('Responses exported'); } }, { label: 'Delete draft', destructive: true, confirm: { title: 'Delete Client intake?', message: 'The unpublished questions will be discarded. This cannot be undone.', confirmLabel: 'Delete draft', tone: 'danger' }, onAction: () => { toast('Draft deleted'); } }]} /></Specimen>
      <Specimen caption="Narrow, long action labels and a disabled action"><div style={{ width: '100%', maxWidth: 320 }}><BulkBar count={2} total={21} note="Signed documents cannot be deleted." onClear={() => toast('Selection cleared')} actions={[{ label: 'Download signing certificates', onAction: () => { toast('Certificates prepared'); } }, { label: 'Delete documents', destructive: true, disabled: true, confirm: 'Delete documents?', onAction: () => {} }]} /></div></Specimen>
      <Specimen caption="Pending and failed actions"><BulkBar count={1} total={6} onClear={() => toast('Selection cleared')} actions={[{ label: 'Export as CSV', onAction: () => new Promise(resolve => setTimeout(resolve, 1200)) }, { label: 'Send to Fennec', onAction: async () => { throw new Error('Fennec did not answer. Try again in a minute.'); } }]} /></Specimen>
    </Section>
    <Section title="Link filter figure" lede="A figure above a list that filters it when pressed, such as two documents awaiting signatures. It is a plain link, so the filter lives in the address.">
      <Specimen caption="Pressed wins over all four tones"><FiguresBand label="Server filters">{(['plain', 'attention', 'urgent', 'past'] as const).map((tone, i) => <Figure key={tone} name={['Drafts', 'Awaiting signatures', 'Declined, needs a reply', 'Expired requests'][i]} value={[4, 2, 1, 3][i]} unit="documents" tone={tone} pressed filterHref={figureHref(`status=${tone}`, 'status', tone)} />)}</FiguresBand></Specimen>
      <div className="sr-grid">{['rest', 'hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={`Filter link: ${state}`}><Force state={state === 'rest' ? undefined : state}><FiguresBand label="Document filter"><Figure name="Out for signature" value={2} unit="documents" filterHref="?status=pending" pressed={state === 'focus'} /></FiguresBand></Force></Specimen>)}</div>
    </Section>
    <Section title="TableScroller and OpenRow" lede="Table wraps its rows in TableScroller, which keeps a pinned column's seam at its measured edge; use it directly only around a table drawn by hand. OpenRow lets the whole row open its record without adding a tab stop: the link in the row stays the keyboard's way in.">
      <Specimen wide caption="A row that opens its document"><Preview of="Selection/TableScroller" /></Specimen>
    </Section>
    <Section title="ActivityLog" lede="A product's activity log: what happened and to which record, who did it and when, newest first, with the product's filters above and its pager under. The product keeps its own query and its own words for each action and passes them in as entries. On a phone each entry is one record.">
      <Specimen wide caption="A settings page's log, one page of many: a timeline by default"><Preview of="ActivityLog/ActivityLog" /></Specimen>
      <Specimen wide caption="Both views offered: the switch remembers each person's choice for this list"><ActivityLog caption="Activity log" switchKey="den-showroom-activity-view" timeZone="Europe/London" entries={ACTIVITY} /></Specimen>
      <Specimen wide caption="The table view"><ActivityLog caption="Activity log" view="table" timeZone="Europe/London" entries={ACTIVITY} /></Specimen>
      <Specimen wide caption="Nothing recorded yet"><ActivityLog caption="Activity log" entries={[]} empty={{ title: 'Nothing yet', hint: 'Changes a manager makes here are listed as they happen.' }} /></Specimen>
      <Specimen wide caption="Nothing recorded yet, as a table"><ActivityLog caption="Activity log" view="table" entries={[]} empty={{ title: 'Nothing yet', hint: 'Changes a manager makes here are listed as they happen.' }} /></Specimen>
      <Specimen wide caption="Loading the first page"><ActivityLog caption="Activity log" entries={[]} loading /></Specimen>
      <Specimen wide caption="Loading the first page, as a table"><ActivityLog caption="Activity log" view="table" entries={[]} loading /></Specimen>
    </Section>
    <Section title="ApiKeysPanel" lede="A product's API keys: what each is for and who it acts for, its scope, when it was made, last used and expires, and Revoke behind the row's menu, asked first. ApiKeyForm makes one, and shows the key once, above its fields. The product keeps its own query, actions and words.">
      <Specimen wide caption="Keys with scopes and expiry, one expired"><Preview of="ApiKeysPanel/ApiKeysPanel" /></Specimen>
      <Specimen wide caption="Nothing made yet"><ApiKeysPanel caption="API keys" keys={[]} revoke={async () => ({ ok: true })} empty={{ title: 'No keys yet', hint: 'Create one below to call the API.' }} /></Specimen>
      <Specimen caption="Making a key: submit it to see the key shown once"><Preview of="ApiKeyForm/ApiKeyForm" /></Specimen>
    </Section>
    <Section title="WebhooksPanel" lede="A product's outgoing webhook endpoints: each address and the events it is sent, enabled or paused, when it was registered, and Pause or Resume, Rotate secret and Delete behind its menu (WebhookActions). WebhookForm registers one and shows its signing secret once. Delivery attempts are the product's own page, reached from the row.">
      <Specimen wide caption="One enabled endpoint with a page of its own, one paused"><Preview of="WebhooksPanel/WebhooksPanel" /></Specimen>
      <Specimen caption="Registering an endpoint"><Preview of="WebhookForm/WebhookForm" /></Specimen>
    </Section>
    <Section title="ViewSwitch" lede="Table or Timeline, for a list that offers both: the ViewSwitcher with the two views' words and marks, in the list's toolbar. Inside a ViewFrame it follows the frame's choice, which each person's browser remembers per list, and each ViewPane draws only while its view is the chosen one. Draw it only where both views are offered.">
      <Specimen caption="In a list's frame"><Preview of="ViewSwitch/ViewSwitch" /></Specimen>
    </Section>
    <Section title="Count on the band" lede="A count on a toolbar band or in a segment, in tabular figures. It writes the same .fx-count as Notice's Count, so the two never drift apart.">
      <Specimen wide caption="Beside a band's label"><Preview of="ToolbarBand/Count" /></Specimen>
    </Section>
  </Page>;
}
