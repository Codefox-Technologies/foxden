import { useState, type ReactNode } from 'react';
import { Avatar, Person } from '@brand/react/Avatar';
import { Button, Card, CardHeader, CardBody, CardFooter, CardSep, SubHead, Chip } from '@brand/react/controls';
import { List, ListGroup, ListItem } from '@brand/react/List';
import { Tree, type TreeItem } from '@brand/react/Tree';
import { SortableList, type SortableRecord } from '@brand/react/SortableList';
import { HoverCard } from '@brand/react/HoverCard';
import { LocalTime } from '@brand/react/LocalTime';
import { CopyButton } from '@brand/react/copy';
import { Link } from '@brand/react/Link';
import { Icon } from '@brand/react/icons';
import { Dot } from '@brand/react/Marks';
import { Checkbox } from '@brand/react/Choice';
import { EmptyState } from '@brand/react/feedback';
import { SkeletonRows } from '@brand/react/Skeleton';
import { Kbd } from '@brand/react/Kbd';
import { Force, InUse, Page, Section, Specimen } from '../kit';

const Grid = ({ children }: { children: ReactNode }) => <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 310px), 1fr))', gap: 16, alignItems: 'start' }}>{children}</div>;
const states = ['rest', 'hover', 'focus', 'pressed'] as const;
const pages: TreeItem[] = [
  { id: 'sales', label: 'Sales playbook', icon: <Icon name="file" />, children: [
    { id: 'discovery', label: 'Discovery questions', href: '#/lists-kit' },
    { id: 'pricing', label: 'Pricing and proposals', children: [
      { id: 'halcyon', label: 'Halcyon Health renewal', href: '#/lists-kit' },
      { id: 'lumen', label: 'Lumenworks proposal', href: '#/lists-kit' },
    ] },
  ] },
  { id: 'delivery', label: 'Delivery handbook', icon: <Icon name="file" />, children: [
    { id: 'onboarding', label: 'New site onboarding', href: '#/lists-kit' },
    { id: 'handover', label: 'Customer handover', href: '#/lists-kit' },
  ] },
  { id: 'archive', label: 'Archived agreements', icon: <Icon name="file" />, href: '#/lists-kit' },
];
const review = [{ id: 'draft', label: 'Prepare the contract redline' }, { id: 'legal', label: 'Ask legal to review the hosting terms' }, { id: 'send', label: 'Send the agreed terms to Dana' }];

function PersonPreview() {
  return <><CardBody size="sm"><Person name="Priya Raman" size="lg" detail="Account director at Lumenworks" /><p>Owns the Halcyon Health renewal and the handover to delivery.</p><Link href="mailto:p.raman@lumenworks.example">p.raman@lumenworks.example</Link></CardBody>
    <CardFooter actions={<><CopyButton value="p.raman@lumenworks.example" label="Copy email" /><Link href="#/people" standalone>Open profile</Link></>} /></>;
}

function Inbox() {
  const [current, setCurrent] = useState('marcus');
  const [resolved, setResolved] = useState<string[]>([]);
  const people = [
    { id: 'daniel', name: 'Daniel Osei', subject: "Stove will not light after cleaning", time: '11:13', detail: 'Customer support, with the agent' },
    { id: 'isabel', name: 'Isabel Moreno', subject: 'Waterproofing advice for my jacket', time: '11:10', detail: 'Customer support, unassigned' },
    { id: 'marcus', name: 'Marcus Webb', subject: 'Where is my order NW-48177?', time: '10:57', detail: 'Customer support, assigned to Priya' },
  ];
  const selected = people.find(person => person.id === current)!;
  return <Grid><Card title="Northwind Outdoor" count={people.length} aside="Today" ruled footer={<Link href="#/lists-kit" standalone>View all conversations</Link>}>
    <List label="Northwind inbox" roving variant="dense"><ListGroup label="Today" count={3} aside="15 October">
      {people.map(person => <ListItem key={person.id} title={person.name} lead={<Avatar name={person.name} size="md" />} sub={person.subject} meta={person.time} current={current === person.id} done={resolved.includes(person.id)} onSelect={() => setCurrent(person.id)} />)}
    </ListGroup></List>
  </Card><Card title={selected.name} count={resolved.includes(current) ? 'Resolved' : 'Open'} ruled actions={<Button size="sm" disabled={resolved.includes(current)} onClick={() => setResolved(previous => [...previous, current])}>Resolve</Button>}>
    <CardBody><SubHead>{selected.detail}</SubHead><p>{selected.subject}</p><p>The selected conversation opens here. Resolve it to see the completed row state.</p></CardBody>
    <CardFooter><span>Last visitor message</span><LocalTime at={`2026-10-15T${selected.time}:00Z`} format="time" tz="UTC" /></CardFooter>
  </Card></Grid>;
}

export function ListsKitPage() {
  const [picked, setPicked] = useState('contract');
  const [treeValue, setTreeValue] = useState('halcyon');
  const [expanded, setExpanded] = useState(['sales', 'pricing']);
  const [ordered, setOrdered] = useState(review);
  const [signed, setSigned] = useState(false);
  return <Page title="Lists and cards" lede="Record rows, card parts, nested pages, reorderable work and previews, in the product chosen above.">
    <InUse>
      <Section title="Northwind Outdoor inbox" lede="A working record list drawn from the Culpeo reference: day headings, faces, a current conversation and a separate record panel. Resolve the selected record to see its completed state."><Inbox /></Section>
      <Section title="Halcyon Health meeting follow-up" lede="Arctic's action items and decisions, composed from the same lists and card parts."><Grid>
        <Card title="Action items" count={3} aside="2 open" ruled footer={<Link href="#/lists-kit" standalone>View all commitments</Link>}><List variant="dense"><ListItem title="Send the redline to Dana" lead={<Avatar name="Tom Okafor" />} sub="Tom Okafor" meta="By 3 November" attention /><ListItem title="Book the legal review" lead={<Avatar name="Priya Raman" />} sub="Priya Raman" meta="20 October" /><ListItem title="Confirm London hosting" lead={<Avatar name="Dana Whitfield" />} sub="Dana Whitfield" done /></List></Card>
        <Card><CardHeader title="Decisions" count={2} ruled /><List variant="plain"><ListItem title="Move to per-site pricing" sub="Subject to the contract changes" lead={<Icon name="check" />} /><ListItem title="Keep UK data in London" sub="Hosting terms go into the renewal" lead={<Icon name="check" />} /></List><CardFooter><span>Recorded</span><LocalTime at="2026-10-14T11:31:00Z" format="datetime" tz="UTC" /></CardFooter></Card>
      </Grid></Section>
    </InUse>
    <Section title="List" lede="A column of records, such as conversations or tasks, with the open one marked. A named list can take the arrow keys and typing to move between rows.">
      <Grid>
        <Specimen caption="Plain: a team's work"><List label="Team work"><ListItem title="Dana Whitfield" lead={<Avatar name="Dana Whitfield" />} sub="Commercial lead" meta="4 deals" /><ListItem title="Tom Okafor" lead={<Avatar name="Tom Okafor" />} sub="Solution architect" meta="2 reviews" /></List></Specimen>
        <Specimen caption="Dense: speakers"><List label="Speakers" variant="dense"><ListItem title="Priya Raman" lead={<Avatar name="Priya Raman" />} sub="Account director" meta="9 turns" /><ListItem title="Marcus Ellery" lead={<Avatar name="Marcus Ellery" />} sub="Head of procurement" meta="6 turns" /></List></Specimen>
        <Specimen caption="Striped: response summary"><List label="Reasons for choosing Northwind" variant="striped"><ListItem title="Made for wet weather" meta="48 responses" /><ListItem title="Recommended by a friend" meta="31 responses" /><ListItem title="Repair service included" meta="22 responses" /></List></Specimen>
        <Specimen caption="Arrow navigation, controlled current"><List label="Meeting records" roving variant="dense"><ListItem title="Contract redline" current={picked === 'contract'} onSelect={() => setPicked('contract')} sub="Next review on 20 October" /><ListItem title="Hosting schedule" current={picked === 'hosting'} onSelect={() => setPicked('hosting')} sub="London region confirmed" /><ListItem title="Service terms" current={picked === 'terms'} onSelect={() => setPicked('terms')} sub="Ready for legal review" /></List></Specimen>
        <Specimen caption="Native links, ordinary Tab order"><List label="Documents"><ListItem title="Mutual NDA, Lumenworks" href="#/lists-kit" lead={<Icon name="file" />} sub="Waiting for Marcus Ellery" /><ListItem title="Northwind service agreement" href="#/lists-kit" lead={<Icon name="file" />} sub="Two signatures complete" /></List></Specimen>
        <Specimen caption="A leading control and an independent trailing action"><List label="Actions"><ListItem title="Send the hosting schedule" lead={<Checkbox aria-label="Complete hosting schedule" checked={signed} onCheckedChange={setSigned} />} done={signed} sub="Priya Raman, due 3 November" trail={<Button size="sm" onClick={() => setSigned(true)} disabled={signed}>Complete</Button>} /></List></Specimen>
      <Specimen caption="Long titles wrap, end slots ellipsise"><div style={{ width: "100%", maxWidth: 340 }}><List label="Decisions and inboxes"><ListItem wrap title="Move Halcyon from per-seat to per-site pricing, with new sites prorated from go-live" lead={<Chip tone="success">1</Chip>} /><ListItem title="Ravi Patel" sub="Zip broke on the Torridon jacket" lead={<Avatar name="Ravi Patel" size="sm" />} meta={<><Dot hue="orange" size="sm">Returns and warranty</Dot><Person name="Maya Okafor" size="xs" /></>} trail="10:34" /></List></div></Specimen>
      </Grid>
      <Grid>{states.map((state, index) => <Specimen key={state} caption={`Current row, ${state}`}><Force state={state === 'rest' ? undefined : state}><List label={`${state} example`}><ListItem title={['October pipeline review', 'New site onboarding', 'Renewal decision', 'Delivery handover'][index]!} current href="#/lists-kit" sub={['Open meeting', 'Open project', 'Open decision', 'Open record'][index]} /></List></Force></Specimen>)}</Grid>
      <Grid>
        <Specimen caption="Done: a check and muted title"><List><ListItem title="Confirm UK hosting" done sub="Tom confirmed the London region" /></List></Specimen>
        <Specimen caption="Attention: needs doing, with an icon"><List><ListItem title="Assign the visitor's reply" attention sub="Unassigned for 3 hours" trail={<Button size="sm">Assign</Button>} /></List></Specimen>
        <Specimen caption="Current and attention keep both meanings"><Force state="focus"><List><ListItem title="Approve the onboarding plan" current attention href="#/lists-kit" sub="Waiting for your review" /></List></Force></Specimen>
        <Specimen caption="Disabled action"><List><ListItem title="Locked annual report" onSelect={() => {}} disabled sub="Editing is unavailable while the report is signed" /></List></Specimen>
        <Specimen caption="Long title, full text on hover; 260px"><div style={{ width: '100%', maxWidth: 260 }}><List variant="dense"><ListItem title="Halcyon Health's agreement for every new site in the United Kingdom" href="#/lists-kit" lead={<Icon name="file" />} sub="Procurement review is still in progress" meta="3 November" trail={<Button size="sm">Review</Button>} /></List></div></Specimen>
        <Specimen caption="Loading records"><div role="group" aria-busy="true" aria-label="Loading meeting records"><SkeletonRows rows={2} /></div></Specimen>
        <Specimen caption="Empty collection"><EmptyState title="No decisions recorded" hint="Decisions agreed in this meeting will appear here." /></Specimen>
      </Grid>
    </Section>
    <Section title="ListGroup" lede="A heading that gathers list rows, such as by day, with its count. Screen readers hear the rows as part of the group.">
      <Grid><Specimen caption="Two day groups"><List variant="dense"><ListGroup label="Today" count={2} aside="15 October"><ListItem title="Engineering standup" meta="09:30" sub="Google Meet, 9 minutes" /><ListItem title="Design review" meta="14:30" sub="Calendar invitation accepted" /></ListGroup><ListGroup label="Yesterday" count={1} aside="14 October"><ListItem title="Q4 pricing review" meta="11:00" sub="Halcyon Health, 31 minutes" done /></ListGroup></List></Specimen>
        <Specimen caption="No records in this group"><List><ListGroup label="Next week" count={0} aside="19 to 25 October" /></List><CardBody size="sm"><p>No meetings scheduled yet.</p></CardBody></Specimen></Grid>
    </Section>
    <Section title="Card" lede="A bordered surface for one part of a page or a record. Its body is unpadded, so put content in CardBody unless it is a list or a table that runs to the edge."><Grid>
      <Specimen caption="Title, subtitle and actions"><Card title="Document" subtitle="Mutual NDA, Lumenworks" actions={<Button size="sm">Download</Button>}><CardBody>Two pages, four signature fields.</CardBody></Card></Specimen>
      <Specimen caption="Count, aside, ruled and footer"><Card title="Signers" count={2} aside={<Chip tone="quiet">In parallel</Chip>} ruled footer={<Link href="#/lists-kit" standalone>View signing activity</Link>}><List variant="dense"><ListItem title="Priya Raman" lead={<Avatar name="Priya Raman" />} sub="Signed at 11:42" done /><ListItem title="Marcus Ellery" lead={<Avatar name="Marcus Ellery" />} sub="Viewed, not signed" meta="2 fields left" /></List></Card></Specimen>
      <Specimen caption="Headerless surface"><Card><CardBody size="sm">Keep this private until the review is complete. You can invite colleagues from Sharing.</CardBody></Card></Specimen>
    </Grid></Section>
    <Section title="CardHeader" lede="The top of a card: its title, an optional subtitle and count, and its actions. The actions wrap together on a narrow card."><Grid>
      <Specimen caption="Composable header"><Card><CardHeader title="Action items" count={4} subtitle="Three remain open" aside="From this meeting" actions={<Button size="sm">Add action</Button>} ruled /><CardBody>Review the owners before sending the summary.</CardBody></Card></Specimen>
      <Specimen caption="Under a section's own heading: as h3"><Card><CardHeader as="h3" title="Which best describes your role?" subtitle="132 answers · pick one" /><CardBody>A card inside a section titled by its own h2 takes h3, so a screen reader's outline reads the section, then the card.</CardBody></Card></Specimen>
      <Specimen caption="Long heading and actions at 280px"><div style={{ width: '100%', maxWidth: 280 }}><Card><CardHeader title="Halcyon Health's new site onboarding commitments" count={0} subtitle="No follow-up meetings arranged" aside="Updated today" actions={<><Button size="sm">Edit</Button><Button size="sm">Share</Button></>} ruled /></Card></div></Specimen>
    </Grid></Section>
    <Section title="CardBody" lede="The padded inside of a card, where text and fields go. A reading body keeps long copy to a comfortable line length."><Grid>
      <Specimen caption="Default, 20px"><Card><CardBody><p>The contract includes UK hosting and a two-week onboarding period for new sites.</p></CardBody></Card></Specimen>
      <Specimen caption="Small, 16px"><Card><CardBody size="sm">Next review: 20 October, 15:00.</CardBody></Card></Specimen>
      <Specimen caption="Reading measure"><Card><CardBody reading><p>Halcyon is ready to move to per-site pricing if the contract guarantees UK hosting. Send the revised terms to Dana by 3 November so the board can consider the renewal on 12 November.</p></CardBody></Card></Specimen>
    </Grid></Section>
    <Section title="CardFooter" lede="A ruled footer, with actions on the right or one View all link."><Grid>
      <Specimen caption="Actions"><Card><CardBody>Ready to send the updated summary?</CardBody><CardFooter actions={<><Button size="sm">Keep draft</Button><Button size="sm" variant="primary">Send summary</Button></>} /></Card></Specimen>
      <Specimen caption="View all"><Card><CardBody>The two most recent signers are shown above.</CardBody><CardFooter><Link href="#/lists-kit" standalone>View all signers</Link></CardFooter></Card></Specimen>
    </Grid></Section>
    <Section title="CardSep and SubHead" lede="CardSep separates parts without adding padding. SubHead names a card's subsection in the muted 12px label register."><Specimen caption="Two reading sections"><Card><CardBody size="sm"><SubHead>Agreed</SubHead><p>UK hosting stays in the London region.</p></CardBody><CardSep /><CardBody size="sm"><SubHead>Still to confirm</SubHead><p>Legal will check the sub-processor schedule before renewal.</p></CardBody></Card></Specimen></Section>
    <Section title="Tree" lede="Nested pages or folders that open and close, such as a library's agreements. Arrow keys move, Enter opens and typing finds a name."><Grid>
      <Specimen caption="Controlled page navigation"><Tree label="Sales knowledge" items={pages} value={treeValue} onValueChange={setTreeValue} expanded={expanded} onExpandedChange={setExpanded} /><p className="fx-hint">Current record: {treeValue}</p></Specimen>
      <Specimen caption="Uncontrolled, all branches closed"><Tree label="Handbooks" items={pages} defaultValue="archive" /></Specimen>
      <Specimen caption="Empty tree"><Tree label="Project pages" items={[]} /><CardBody size="sm">Create a page to start this project's handbook.</CardBody></Specimen>
      <Specimen caption="Long node at 260px"><div style={{ width: '100%', maxWidth: 260 }}><Tree label="Renewal files" items={[{ id: 'long', label: 'The full procurement and onboarding schedule for every Halcyon Health site', href: '#/lists-kit' }]} defaultValue="long" /></div></Specimen>
      {states.filter(state => state !== 'rest').map(state => <Specimen key={state} caption={`Current node, ${state}`}><Force state={state} target={state === 'focus' ? '[role="treeitem"]' : '.fx-tree-row'}><Tree label={`${state} tree`} items={[{ id: 'current', label: `${state === 'hover' ? 'Customer' : state === 'focus' ? 'Partner' : 'Delivery'} handbook`, href: '#/lists-kit' }]} defaultValue="current" /></Force></Specimen>)}
    </Grid></Section>
    <Section title="SortableList" lede={<>A short list people put in order, such as who reviews and signs next. Drag a row by its handle, press <Kbd keys={['alt', 'ArrowUp']} /> or <Kbd keys={['alt', 'ArrowDown']} />, or use the nudge buttons; Escape cancels a drag.</>}><Grid>
      <Specimen caption="Controlled review order"><SortableList label="Review order" items={ordered} onReorder={setOrdered} renderItem={item => item.label} /></Specimen>
      <Specimen caption="Locked rows are barriers"><SortableList label="Signature sequence" defaultItems={[{ id: 'one', label: 'Priya has signed', locked: true }, { id: 'two', label: 'Marcus reviews next' }, { id: 'three', label: 'Dana countersigns last' }]} renderItem={item => <>{item.label}{item.locked && <span className="fx-hint"> (locked)</span>}</>} /></Specimen>
      <Specimen caption="Disabled list"><SortableList label="Archived steps" defaultItems={[{ id: 'archived', label: 'Archive the approved proposal' }]} disabled renderItem={item => item.label} /></Specimen>
      <Specimen caption="Empty order"><SortableList<SortableRecord> label="Follow-up order" defaultItems={[]} renderItem={item => item.label} /><CardBody size="sm">No follow-ups to arrange.</CardBody></Specimen>
      <Specimen caption="Long content at 280px"><div style={{ width: '100%', maxWidth: 280 }}><SortableList label="Onboarding tasks" defaultItems={[{ id: 'training', label: 'Arrange training for all regional administrators before the first new site opens' }, { id: 'access', label: 'Confirm access for the site managers' }]} renderItem={item => item.label} /></div></Specimen>
      {states.filter(state => state !== 'rest').map(state => <Specimen key={state} caption={`Handle, ${state}`}><Force state={state}><SortableList label={`${state} reorder`} defaultItems={[{ id: state, label: `${state === 'hover' ? 'Check' : state === 'focus' ? 'Confirm' : 'Send'} the delivery schedule` }]} renderItem={item => item.label} /></Force></Specimen>)}
    </Grid></Section>
    <Section title="HoverCard" lede="A delayed preview on hover and keyboard focus. The trigger stays a link; focus is never trapped, and Escape closes it. Keep every essential action available on the linked page too."><Grid>
      <Specimen caption="Person preview, 350ms open / 200ms close"><HoverCard trigger={<Link href="#/people">Priya Raman</Link>} content={<PersonPreview />} aria-label="Priya Raman preview" /></Specimen>
      <Specimen caption="Immediate record preview"><HoverCard openDelay={0} closeDelay={350} trigger={<Link href="#/lists-kit">Mutual NDA, Lumenworks</Link>} aria-label="NDA preview" content={<><CardHeader title="Mutual NDA, Lumenworks" subtitle="Waiting for one signature" /><CardBody size="sm">Marcus viewed the invitation at 11:43. Two fields remain.</CardBody><CardFooter><Link href="#/lists-kit" standalone>Open document</Link></CardFooter></>} /></Specimen>
      <Specimen caption="The person card's content, shown inline"><Card><PersonPreview /></Card></Specimen>
      {states.filter(state => state !== 'rest').map(state => <Specimen key={state} caption={`Preview link, ${state}`}><Force state={state}><HoverCard trigger={<Link href="#/people">{state === 'hover' ? 'Dana Whitfield' : state === 'focus' ? 'Tom Okafor' : 'Marcus Ellery'}</Link>} content={<CardBody size="sm">Open the profile to see contact details and recent activity.</CardBody>} aria-label="Person preview" /></Force></Specimen>)}
    </Grid></Section>
    <Section title="LocalTime" lede="A time written for its reader: relative while it is recent, and in their own time zone once the page has loaded. Hover it for the exact instant."><Grid>
      {(['relative', 'time', 'date', 'datetime'] as const).map((format, index) => <Specimen key={format} caption={format}><LocalTime at={`2026-10-${15 + index}T11:42:19Z`} format={format} /></Specimen>)}
      <Specimen caption="Explicit London zone"><LocalTime at="2026-10-20T15:00:00Z" tz="Europe/London" /></Specimen>
      <Specimen caption="UTC audit timestamp"><LocalTime at="2026-10-15T11:42:56Z" tz="UTC" /></Specimen>
      <Specimen caption="Missing source timestamp"><LocalTime at="" /></Specimen>
    </Grid></Section>
  </Page>;
}
