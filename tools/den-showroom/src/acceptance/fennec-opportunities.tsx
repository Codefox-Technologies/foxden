/** The lab's five visible pipeline columns; omitted deals are never invented. */
import { useState } from 'react';
import { Person } from '@brand/react/Avatar';
import { Board, BoardCard, type BoardColumnData } from '@brand/react/Board';
import { Button, Chip } from '@brand/react/controls';
import { FilterMenu } from '@brand/react/Filter';
import { PageHeader } from '@brand/react/feedback';
import { Figure, FiguresBand } from '@brand/react/Figures';
import { HeadBand, ScopeLine } from '@brand/react/Frame';
import { Icon } from '@brand/react/icons';
import { SearchInput } from '@brand/react/inputs';
import { Link } from '@brand/react/Link';
import { LogoTile, Urgency } from '@brand/react/Marks';
import { MachineLine } from '@brand/react/MachineLine';
import { Alert, Insight } from '@brand/react/Notice';
import { Menu, MenuButton, MenuContent, MenuItem } from '@brand/react/Popover';
import { Table, THead, TBody, Tr, Th, Td } from '@brand/react/Table';
import { ToolbarBand } from '@brand/react/ToolbarBand';
import { ViewSwitcher } from '@brand/react/ViewSwitcher';
import { toast } from '@brand/react/Toaster';
import data from './part-two-data.json';
import { LibraryGaps } from './gaps';

const preview = (action: string) => toast(`${action} is outside this acceptance preview.`);
const money = (value: number) => value.toLocaleString('en-GB').replaceAll(',', ' ');
type Deal = { id: string; title: string; meta: string; owner: string | null; value?: number; close?: string | null; warmth?: number; days: number; lead?: boolean; sat?: boolean };
const columns: BoardColumnData<Deal>[] = data.stages.map((stage, index) => ({
  id: stage.name, title: stage.name, ghost: stage.lead, stage: stage.lead ? undefined : (index - 1) as 1 | 2 | 3,
  total: stage.lead ? stage.name === 'Discovery sat' ? 'Qualify one to open it' : 'Meetings to hold' : `${money(stage.total!)} USD · ${money(stage.total! * stage.prob! / 100)} weighted`,
  progress: stage.lead ? undefined : stage.prob! * 3 / 100, count: stage.lead ? undefined : stage.deals!.length + (stage.more ?? 0),
  items: stage.lead ? stage.leads!.map(([title, person, owner, sat]) => ({ id: String(title), title: String(title), meta: String(person), owner: owner ? String(owner) : null, lead: true, sat: !!sat, days: 0 })) : stage.deals!.map(([title, kind, value, close, owner, warmth, days]) => ({ id: String(title), title: String(title), meta: String(kind), owner: String(owner), value: Number(value), close: close ? String(close) : null, warmth: Number(warmth), days: Number(days) })),
}));
const groups = [
  { label: 'Leads, not opportunities yet', columns: data.stages.filter(stage => stage.lead).map(stage => stage.name) },
  { label: 'Opportunities', columns: data.stages.filter(stage => !stage.lead).map(stage => stage.name) },
];
function DealCard({ deal }: { deal: Deal }) {
  const days = deal.close ? Math.round((Date.parse(deal.close) - Date.parse('2026-10-15')) / 86400000) : null;
  return <BoardCard tone={days !== null && days < 0 ? 'urgent' : 'plain'} title={deal.title} meta={deal.meta} lead={<LogoTile name={deal.title} />} value={deal.value === undefined ? undefined : `${money(deal.value)} USD`} face={<Person name={deal.owner ?? undefined} size="xs" />} endMeta={deal.lead ? `${deal.days}d in stage` : <><Icon name="hourglass" size={14} />{deal.days}d in stage</>} onClick={() => preview(deal.title)} action={deal.lead && deal.sat ? <Button size="xs" aria-label={`Qualify ${deal.title}`} trailing={<Icon name="arrow-right" />} onClick={() => preview(`Qualify ${deal.title}`)}>Qualify</Button> : undefined} chips={<>
    {deal.lead ? <><Chip size="sm">Lead</Chip><Chip size="sm" tone={deal.sat ? 'info' : 'quiet'} icon={<Icon name={deal.sat ? 'calendar-check' : 'calendar'} />}>{deal.sat ? 'Met Thu 15 Oct' : 'No meeting set'}</Chip></> : <>
      <Chip size="sm" icon={<Icon name="calendar" />}>{deal.close ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(deal.close)) : 'No close date'}</Chip>
      {days !== null && days < 0 && <Urgency tone="urgent" icon={<Icon name="calendar-x" />}>{-days}d past close</Urgency>}
      {days !== null && days >= 0 && days <= 7 && <Urgency tone="attention" icon={<Icon name="calendar-clock" />}>{days === 1 ? 'Closes tomorrow' : `In ${days}d`}</Urgency>}
      {deal.warmth! >= 70 && <Chip tone="success" size="sm" icon={<Icon name="flame" />}>Warm</Chip>}{deal.warmth! <= 30 && <Chip tone="info" size="sm" icon={<Icon name="snowflake" />}>Cold</Chip>}
    </>}
  </>} />;
}
export function FennecOpportunities() {
  const [query, setQuery] = useState(''), [view, setView] = useState('board');
  const [filters, setFilters] = useState<Record<string, string>>({});
  // A search or a filter counts only what it finds, so a column's declared total stands only unfiltered.
  const visible = columns.map(column => ({ ...column, count: query || filters.owner ? undefined : column.count, items: column.items.filter(deal => `${deal.title} ${deal.meta}`.toLowerCase().includes(query.toLowerCase()) && (!filters.owner || deal.owner === filters.owner)) }));
  const records = visible.flatMap(column => column.items.map(deal => ({ ...deal, stage: column.title })));
  return <>
    <HeadBand><PageHeader title="Opportunities" description="Codefox Services · 22 open across 5 stages · whole team" actions={<><Button onClick={() => preview('Export CSV')}><Icon name="download" />Export CSV</Button><Button onClick={() => preview('Referrals to agree')}><Icon name="handshake" />Referrals to agree</Button><Button variant="primary" onClick={() => preview('New opportunity')}><Icon name="plus" />New opportunity</Button></>} />
      <ScopeLine icon={<Icon name="users" />} scope="Whole team">Codefox Services · live, updated 11:42 · figures in USD, rounded to the dollar</ScopeLine>
      <FiguresBand label="Pipeline figures"><Figure name="Weighted pipeline" value="132 250" unit="USD" detail="Deal value × stage weight, 22 open" /><Figure name="Open pipeline" value="900 500" unit="USD" detail="1 deal without a value" /><Figure name="Closing this month" value="6" unit="deals" detail="262 500 USD, Kestrel Health tomorrow" /><Figure name="Past close or gone cold" tone="urgent" parts={[{ value: 2, unit: 'past close', tone: 'urgent' }, { value: 2, unit: 'gone cold', tone: 'attention' }]} detail="Verde Mobility 4 days past close" /></FiguresBand>
    </HeadBand>
    <div className="acceptance-fennec-opportunities">
      <Insight variant="inline" icon={<Icon name="chart-pie" />} title="Pipeline concentration: two thirds of the weighted pipeline sits in Proposal and Negotiation" provenance={<MachineLine by="Computed" icon={<Icon name="calculator" />}>from the 22 open deals · 11:42 · not a forecast</MachineLine>} action={<Link href="#/acceptance/fennec-opportunities" onClick={event => { event.preventDefault(); preview('Proposal and Negotiation are not supplied in the lab data'); }}>Show those deals<Icon name="arrow-right" /></Link>}>89 300 of 132 250 USD weighted</Insight>
      <ToolbarBand label="Opportunity filters and views"><SearchInput aria-label="Search opportunities" placeholder="Search opportunities" value={query} onValueChange={setQuery} /><FilterMenu value={filters} onValueChange={setFilters} facets={[{ name: 'owner', label: 'Owner', options: ['Anselm Clarke', 'Maya Chen', 'Youssef Amari', 'Priya Raman'].map(value => ({ value, label: value, icon: <Person name={value} size="xs" /> })) }]} />
        <Menu><MenuButton label="Group by" value="Stage" /><MenuContent>{['Stage', 'Owner', 'Brand', 'Channel'].map(group => <MenuItem key={group} onSelect={() => group !== 'Stage' && preview(`Group by ${group}`)}>{group}</MenuItem>)}</MenuContent></Menu>
        <ViewSwitcher value={view} onValueChange={setView} views={[{ value: 'board', label: 'Board', icon: <Icon name="kanban" /> }, { value: 'table', label: 'Table', icon: <Icon name="table-2" /> }, { value: 'cards', label: 'Cards', icon: <Icon name="layout-grid" /> }]} />
      </ToolbarBand>
      {view === 'board' ? <Board label="Leads and opportunities by stage" columns={visible} groups={groups} readOnly renderCard={deal => <DealCard deal={deal} />} /> : view === 'table' ? <Table caption="Supplied leads and opportunities" stack><THead><Tr><Th>Company</Th><Th>Stage</Th><Th>Value</Th><Th>Owner</Th></Tr></THead><TBody>{records.map(deal => <Tr key={deal.id}><Td>{deal.title}</Td><Td>{deal.stage}</Td><Td>{deal.value === undefined ? 'Lead' : `${money(deal.value)} USD`}</Td><Td><Person name={deal.owner ?? undefined} size="xs" /></Td></Tr>)}</TBody></Table> : <div className="acceptance-opportunity-cards">{records.map(deal => <DealCard key={deal.id} deal={deal} />)}</div>}
      {!records.length && <Alert tone="plain" size="sm" live="off">No opportunities match. Clear the owner filter or try another search.</Alert>}
      <LibraryGaps fixture="Qualified shows the five of its 12 deals the lab supplies, and Proposal and Negotiation are not supplied. Brand and Channel grouping have no source data, so the board stays read-only." />
    </div>
  </>;
}
