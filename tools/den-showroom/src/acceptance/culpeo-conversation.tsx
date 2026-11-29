/** The lab's inbox, composed from library parts. Only Marcus has a supplied thread. */
import { useState } from 'react';
import { Avatar, Person } from '@brand/react/Avatar';
import { CardBody, CardHeader } from '@brand/react/Card';
import { Button, Card, Chip } from '@brand/react/controls';
import { Thread, Message, type ThreadMessage } from '@brand/react/Conversation';
import { Composer, type ComposerSubmission } from '@brand/react/Composer';
import { FilterMenu, Segmented } from '@brand/react/Filter';
import { PageHeader } from '@brand/react/feedback';
import { HeadBand, ScopeLine } from '@brand/react/Frame';
import { SearchInput } from '@brand/react/inputs';
import { Icon } from '@brand/react/icons';
import { List, ListGroup, ListItem } from '@brand/react/List';
import { Dot, type TagHue } from '@brand/react/Marks';
import { Alert } from '@brand/react/Notice';
import { WaitGauge } from '@brand/react/Now';
import { SplitPane, ListPane } from '@brand/react/SplitPane';
import { ToolbarBand } from '@brand/react/ToolbarBand';
import { toast } from '@brand/react/Toaster';
import { Menu, MenuButton, MenuContent, MenuItem } from '@brand/react/Popover';
import data from './part-two-data.json';

const now = '2026-10-15T11:21:00+01:00';
const visitor = { name: 'Marcus Webb', id: 'contact:marcus-webb', kind: 'visitor', hue: 'rose' } as const;
const priya = { name: 'Priya Shah', id: 'priya@northwind-outdoor.example', kind: 'person', hue: 'bronze' } as const;
const initial: ThreadMessage[] = [
  { id: 'first', author: visitor, time: '2026-10-15T09:09:00+01:00', children: "My order was meant to arrive Tuesday and tracking hasn't moved since Monday morning. Can you check what's going on?" },
  { id: 'reply', author: priya, own: true, status: 'sent', time: '2026-10-15T09:19:00+01:00', children: "Hi Marcus, thanks for flagging this. I can see the parcel is held at the Daventry hub after a sorting delay. I've raised it with the courier and asked them to prioritise it." },
  { id: 'note', author: priya, own: true, note: true, time: '2026-10-15T09:21:00+01:00', children: 'Courier ticket DPD-99120 opened. Chase tomorrow 10:00 if no movement.' },
  { id: 'latest', author: visitor, time: '2026-10-15T10:57:00+01:00', children: "Thanks. I'm heading off on Saturday so I really need the boots before Friday. Is there anything else you can do?" },
];
const inboxHues: Record<string, TagHue> = { 'Customer support': 'blue', 'Returns and warranty': 'orange', 'Sales and group orders': 'teal' };
export function CulpeoConversation() {
  const [query, setQuery] = useState(''), [tab, setTab] = useState('all');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [resolved, setResolved] = useState(false), [messages, setMessages] = useState(initial);
  const rows = data.conversations.filter(row => row.slice(0, 3).join(' ').toLowerCase().includes(query.toLowerCase()) && (tab !== 'mine' || row[5] === 'Maya Okafor') && (!filters.inbox || row[6] === filters.inbox));
  const send = ({ text, files, mode }: ComposerSubmission) => {
    setMessages(previous => [...previous, { id: `local-${previous.length}`, author: { name: 'Maya Okafor', kind: 'person' }, own: true, time: now, note: mode === 'note', status: 'sent', children: text, attachments: files.map(file => ({ name: file.name, size: file.size, type: file.type })) }]);
    toast('Added to this preview only.');
  };
  return <>
    <HeadBand composition="workspace"><PageHeader title="Inbox" description={`19 conversations, ${resolved ? 11 : 12} not resolved, 3 unassigned`} />
      <ScopeLine icon={<Icon name="inbox" />} scope="Northwind Outdoor">live at 11:21 · a reply is due within 1 hour of the visitor's message, and past 4 hours it is a breach</ScopeLine>
      <ToolbarBand label="Find conversations">
        <SearchInput aria-label="Search people, chats" placeholder="Search people, chats" value={query} onValueChange={setQuery} />
        <Segmented label="Conversations" value={tab} onValueChange={setTab} options={[{ value: 'mine', label: 'Needs me', hint: 1 }, { value: 'all', label: 'All' }]} />
        <FilterMenu value={filters} onValueChange={setFilters} facets={[{ name: 'inbox', label: 'Inbox', options: Object.keys(inboxHues).map(value => ({ value, label: value })) }]} />
      </ToolbarBand></HeadBand>
    <div className="acceptance-culpeo-conversation">
      <SplitPane storageKey="acceptance:culpeo:conversation" label="Conversations" detailLabel="Marcus Webb" defaultSize={420} min={280} max={520}>
        <ListPane title="Conversations" count={19}>
          <List label="Inbox" variant="dense" roving>{['Today', 'Yesterday', 'Earlier'].map((group, index) => {
            const grouped = rows.filter(row => index === 0 ? row[8]!.startsWith('2026-10-15') : index === 1 ? row[8]!.startsWith('2026-10-14') : row[8]!.startsWith('2026-10-13'));
            return grouped.length > 0 && <ListGroup key={group} label={group} count={!query && !filters.inbox && tab === 'all' ? [9, 3, 7][index] : grouped.length} aside={index === 0 ? 'Thu 15 Oct' : index === 1 ? 'Wed 14 Oct' : undefined}>{grouped.map(([name, subject, preview, state, handler, assignee, inbox, since, updated]) => {
              const status = name === 'Marcus Webb' && resolved ? 'resolved' : state;
              const minutes = since ? Math.round((Date.parse(now) - Date.parse(`${since}:00+01:00`)) / 60000) : 0;
              return <ListItem key={name} title={name!} current={name === 'Marcus Webb'} lead={<Avatar name={name!} size="sm" />} sub={`${subject} ${preview}`} onSelect={() => name !== 'Marcus Webb' && toast(`${name}'s thread is not included in the lab data.`)}
                meta={<><Dot hue={inboxHues[inbox!]} size="sm">{inbox}</Dot><Person name={handler === 'agent' ? 'Agent' : assignee || undefined} you={assignee === 'Maya Okafor'} size="xs" mark={handler === 'agent' ? <Icon name="agent" /> : undefined} />{status === 'open' ? <WaitGauge elapsed={minutes} line={60} breach={240}>{minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`}</WaitGauge> : <Chip size="sm" tone={status === 'resolved' ? 'success' : 'info'}>{status === 'resolved' ? 'Resolved' : 'Awaiting visitor'}</Chip>}</>}
                trail={updated!.slice(11)} />;
            })}</ListGroup>;
          })}{!rows.length && <ListItem title="No conversations match" sub="Try another name or clear the filters." />}</List>
        </ListPane>
        <Card><CardHeader title={<Person name="Marcus Webb" hue="rose" size="md" />} subtitle="Where is my order NW-48177? · marcus.webb@outlook.com" actions={<>
          <Menu><MenuButton size="sm" label={<Person name="Priya Shah" hue="bronze" size="xs" />} /><MenuContent>{['Priya Shah', 'Tom Brennan', 'Maya Okafor'].map(name => <MenuItem key={name} onSelect={() => toast(`Assigning to ${name} is outside this preview.`)}>{name}</MenuItem>)}</MenuContent></Menu>
          <Button size="sm" title={resolved ? undefined : 'Mark as resolved'} onClick={() => { setResolved(!resolved); toast(resolved ? 'Conversation reopened.' : 'Conversation resolved.', { action: { label: 'Undo', onClick: () => setResolved(resolved) } }); }}><Icon name={resolved ? 'rotate-ccw' : 'circle-check'} />{resolved ? 'Reopen' : 'Resolve'}</Button>
        </>} /><ToolbarBand label="Conversation state"><Dot hue="blue">Customer support</Dot><Chip tone={resolved ? 'success' : 'warning'} icon={<Icon name={resolved ? 'check-circle' : 'clock'} />}>{resolved ? 'Resolved' : 'Open, needs a reply'}</Chip></ToolbarBand>
          {!resolved && <Alert tone="plain" size="xs" live="off" title="Culpeo's own reply clock (.rclock)">Marcus wrote 10:57 · now 11:21, 24m · reply due 11:57 · breach 14:57</Alert>}
          <Thread label="Conversation with Marcus Webb" now={now} timeZone="Europe/London">{messages.map(message => <Message key={message.id} {...message} timeZone="Europe/London" />)}</Thread>
          <CardBody><Composer name="reply" label="Reply to Marcus Webb" replyingAs="Maya Okafor" allowNotes onSubmit={send} /></CardBody>
        </Card>
      </SplitPane>
      <Alert tone="plain" size="sm" live="off" title="About this fixture">The lab supplies 13 of the 19 rows and only Marcus's thread; the reply clock is Culpeo's own instrument (canon 8).</Alert>
    </div>
  </>;
}
